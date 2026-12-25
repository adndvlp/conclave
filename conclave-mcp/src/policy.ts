/** Request-local scheduling. A wave reserves all first attempts before any provider
 * starts; retries are considered together, only after the first wave settles.
 * Both waves use least-reserved actor first, then stable ID. No per-team ledgers. */
import type { Model, ModelMessage, Participant } from "./schema.ts"

export const ERROR_CODES = [
  "INVALID_CONFIG", "INVALID_INPUT", "BUSY", "CANCELLED", "DEADLINE",
  "BUDGET_EXHAUSTED", "PROVIDER_TIMEOUT", "PROVIDER_AUTH", "PROVIDER_RATE_LIMIT", "PROVIDER_UNAVAILABLE",
  "PROVIDER_HTTP", "PROVIDER_NETWORK", "PROVIDER_PROTOCOL", "PROVIDER_TRUNCATED", "PROVIDER_REFUSED", "RESPONSE_LIMIT", "CONTEXT_LIMIT",
  "PROVIDER_FAILED", "INVALID_SIGNAL", "NO_QUORUM", "PROVIDERS_FAILED", "INTERNAL",
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export class Fault extends Error {
  readonly code: ErrorCode
  readonly retryAfterMs?: number
  /** HTTP status the provider answered with. */
  readonly status?: number
  /** What to fix, for the operator: a field path and a constant reason. Never a value, a
   * secret or its name, a file name or an unknown key: any of them can be private. */
  readonly detail?: string
  constructor(code: ErrorCode, info: { retryAfterMs?: number; status?: number; detail?: string } = {}) {
    super(code === "CANCELLED" ? "Request cancelled" : code)
    this.name = "ConclaveFault"
    this.code = code
    this.retryAfterMs = info.retryAfterMs
    this.status = info.status
    this.detail = info.detail
  }
}
/** The turn was lost to the shared clock or budget, not to the member's own provider. */
export const isCut = (r:{error?:ErrorCode}) => r.error==="DEADLINE" || r.error==="BUDGET_EXHAUSTED"
export const failureCode = (e:unknown): ErrorCode => e instanceof Fault ? e.code : "PROVIDER_FAILED"

export const utf8Bytes = (s:string) => Buffer.byteLength(s,"utf8")
/** Keep the newest text. The marker is inside the byte allowance; never split UTF-8. */
export function truncateUtf8(s:string, max:number, marker="[truncated]\n"):string {
  max=Math.max(0,Math.trunc(max))
  if(utf8Bytes(s)<=max) return s.toWellFormed()
  if(utf8Bytes(marker)>max) marker=""
  const room=max-utf8Bytes(marker)
  if(!room) return marker
  const bytes=Buffer.from(s.slice(-room),"utf8")
  let offset=Math.max(0,bytes.length-room)
  while(offset<bytes.length && (bytes[offset]&0xc0)===0x80) offset++
  return marker+bytes.toString("utf8",offset)
}

// The output cap of one turn covers hidden reasoning plus the visible reply. It is a
// ceiling sent to the provider, not a target: only generated tokens are produced.
export const DEFAULT_OUTPUT_TOKENS = 8_192
export const MAX_OUTPUT_TOKENS = 65_536
/** Reply cap of a member, reasoning included. It never takes more than half of a declared window. */
export const outputCap = (m?:Pick<Model,"limit">) => m?.limit?.output ??
  Math.max(1,Math.min(DEFAULT_OUTPUT_TOKENS,Math.floor((m?.limit?.context??Infinity)/2)))
const MIN_TURN_TOKENS = 1_024
const MAX_CALLS = 72
export const MAX_RESERVED_TOKENS = MAX_CALLS * MAX_OUTPUT_TOKENS
export const MAX_DEADLINE_MS = 900_000
export const MAX_PROVIDER_TIMEOUT_MS = 600_000

export type PolicyOptions = Partial<{
  parallel:number; maxCalls:number; reservedTokens:number; deadlineMs:number;
  providerTimeoutMs:number; retries:number
}>
type Options = Required<PolicyOptions>
function setting(n:number|undefined, fallback:number, min:number, max:number):number {
  if(n===undefined) return fallback
  if(!Number.isSafeInteger(n)||n<min||n>max) throw new Fault("INVALID_CONFIG")
  return n
}
export type Phase = "debate" | "formation" | "local" | "global"
export type PolicyEvent = {requestId:string; phase?:Phase; round?:number; type:"phase_started"|"round_finished"|"vote_rejected"|"request_started"|"provider_started"|"provider_finished"|"provider_failed"|"budget_exhausted"|"request_cancelled"|"request_finished"; offsetMs:number; attempt?:number; code?:ErrorCode; participantId?:string}
type Hooks = { now?:()=>number; random?:()=>number; event?:(e:PolicyEvent)=>void }
type Job = {p:Participant; messages:ModelMessage[]; tokens:number; resolve:(s:string)=>void; reject:(e:Fault)=>void}
type Reserved = {job:Job; attempt:number}
type Outcome = {text:string} | {failure:Fault}
const retryable=new Set<ErrorCode>(["PROVIDER_NETWORK","PROVIDER_RATE_LIMIT","PROVIDER_UNAVAILABLE"])
function sleep(ms:number,signal:AbortSignal){
  return new Promise<void>((resolve,reject)=>{
    if(signal.aborted) {reject(new Fault("CANCELLED"));return}
    const onAbort=()=>{clearTimeout(timer);reject(new Fault("CANCELLED"))}
    const timer=setTimeout(()=>{signal.removeEventListener("abort",onAbort);resolve()},ms)
    signal.addEventListener("abort",onAbort,{once:true})
  })
}
export class RequestScope {
  readonly requestId=crypto.randomUUID()
  readonly options:Readonly<Options>
  readonly startedAt:number
  readonly deadlineAtMs:number
  readonly signal:AbortSignal
  readonly #controller=new AbortController()
  readonly #now:()=>number
  readonly #random:()=>number
  readonly #event?:Hooks["event"]
  #timer:ReturnType<typeof setTimeout>
  #closed=false
  #active=0
  #peak=0
  #reserved=0
  #slots=0
  #attempts=0
  #providerBytes=0
  #textBytes=0
  #observedInputTokens=0
  #observedOutputTokens=0
  #usageReports=0
  #exhausted=false
  #phase?:Phase
  #round?:number
  #phaseCounts:Partial<Record<Phase,number>>={}
  #counts=new Map<string,number>()
  #pending:Job[]=[]
  #runner:Promise<void>|null=null
  constructor(mode:"debate"|"subteams", options:PolicyOptions={}, hostSignal?:AbortSignal, startedAt?:number, hooks:Hooks={}) {
    this.#now=hooks.now??(()=>performance.now())
    this.#random=hooks.random??Math.random
    this.#event=hooks.event
    this.startedAt=startedAt??this.#now()
    const calls=mode==="debate"?40:MAX_CALLS
    const deadlineMs=setting(options.deadlineMs,150_000,1,MAX_DEADLINE_MS)
    this.options=Object.freeze({
      parallel:setting(options.parallel,4,1,8),maxCalls:Math.min(calls,setting(options.maxCalls,calls,1,MAX_CALLS)),
      // Without an explicit budget the ceiling is maxCalls times each member's cap, so
      // the configured plan always fits. An explicit budget is shared by turnTokens().
      reservedTokens:setting(options.reservedTokens,Infinity,1,MAX_RESERVED_TOKENS),
      deadlineMs,
      // Follows the deadline: one silent provider can stall two rounds, never all of them.
      providerTimeoutMs:setting(options.providerTimeoutMs,Math.min(MAX_PROVIDER_TIMEOUT_MS,Math.ceil(deadlineMs*0.4)),1,MAX_PROVIDER_TIMEOUT_MS),retries:setting(options.retries,0,0,1)
    })
    this.deadlineAtMs=this.startedAt+this.options.deadlineMs
    this.signal=hostSignal?AbortSignal.any([hostSignal,this.#controller.signal]):this.#controller.signal
    this.#timer=setTimeout(()=>this.#controller.abort(new Fault("DEADLINE")),Math.max(0,this.deadlineAtMs-this.#now()))
    this.#timer.unref()
    this.#emit("request_started")
  }
  #emit(type:PolicyEvent["type"],attempt?:number,code?:ErrorCode,participantId?:string){
    try { this.#event?.({type,requestId:this.requestId,phase:this.#phase,round:this.#round,offsetMs:Math.max(0,this.#now()-this.startedAt),attempt,code,participantId}) } catch { /* diagnostics are optional */ }
  }
  phaseStarted(phase:Phase,round:number){
    this.#phase=phase;this.#round=round;this.#emit("phase_started")
  }
  roundFinished(){this.#emit("round_finished")}
  rejected(code:ErrorCode){this.#emit("vote_rejected",undefined,code)}
  check(){
    if(this.#now()>=this.deadlineAtMs && !this.#controller.signal.aborted) this.#controller.abort(new Fault("DEADLINE"))
    if(this.signal.aborted || this.#closed) throw new Fault(this.signal.reason instanceof Fault && this.signal.reason.code==="DEADLINE"?"DEADLINE":"CANCELLED")
  }
  /** Why no further work may start, or null. Time and budget end the deliberation with
   * whatever it already decided; a host cancellation throws because nobody is waiting. */
  halted():"deadline"|"budget_exhausted"|null{
    try{this.check()}catch(e){if(failureCode(e)==="DEADLINE")return "deadline";throw e}
    return this.#exhausted?"budget_exhausted":null
  }
  /** Output cap for one turn when `planned` calls (this phase included) are still ahead.
   * An explicit budget is split evenly so that it lasts until the end of the plan; the
   * floor stops it from degrading into replies too short to contain a vote. */
  turnTokens(p:Participant,planned:number):number{
    const calls=Math.max(1,Math.min(planned,this.options.maxCalls-this.#slots))
    const share=Math.floor((this.options.reservedTokens-this.#reserved)/calls)
    return Math.min(outputCap(p.model),Math.max(MIN_TURN_TOKENS,share))
  }
  summary(){
    return {requestId:this.requestId,phaseAttempts:{...this.#phaseCounts},attempts:this.#attempts,reservedAttempts:this.#slots,reservedTokens:this.#reserved,peakConcurrency:this.#peak,
      providerBytes:this.#providerBytes,textBytes:this.#textBytes,usageReports:this.#usageReports,observedInputTokens:this.#observedInputTokens,
      observedOutputTokens:this.#observedOutputTokens,elapsedMs:Math.max(0,this.#now()-this.startedAt),deadlineAtMs:this.deadlineAtMs,budgetExhausted:this.#exhausted}
  }
  /** Queue at most a single phase/round (2–8 actors); batches never run concurrently. */
  complete(p:Participant,messages:ModelMessage[],tokens:number):Promise<string>{
    try { this.check() } catch(e) { return Promise.reject(e) }
    if(!Number.isSafeInteger(tokens)||tokens<=0) return Promise.reject(new Fault("INVALID_INPUT"))
    if(this.#pending.length>=8) return Promise.reject(new Fault("BUSY"))
    const answer=new Promise<string>((resolve,reject)=>this.#pending.push({p,messages,tokens,resolve,reject}))
    if(!this.#runner) this.#runner=Promise.resolve().then(async()=>{
      try{ while(this.#pending.length) await this.#wave(this.#pending.splice(0)) }
      finally{this.#runner=null}
    })
    return answer
  }
  #reserve(jobs:Job[]){
    const freq=(j:Job)=>this.#counts.get(j.p.model.id)??0
    const order=[...jobs].sort((a,b)=>freq(a)-freq(b)||(a.p.model.id<b.p.model.id?-1:a.p.model.id>b.p.model.id?1:0))
    const reserved:Reserved[]=[]
    for(const j of order){
      try { this.check() } catch(e){ j.reject(new Fault(failureCode(e)));continue }
      if(this.#exhausted || this.#slots>=this.options.maxCalls || this.#reserved+j.tokens>this.options.reservedTokens){
        if(!this.#exhausted) this.#emit("budget_exhausted",undefined,"BUDGET_EXHAUSTED")
        this.#exhausted=true; j.reject(new Fault("BUDGET_EXHAUSTED"));continue
      }
      this.#reserved+=j.tokens
      this.#counts.set(j.p.model.id,freq(j)+1)
      reserved.push({job:j,attempt:++this.#slots})
    }
    return reserved
  }
  async #wave(jobs:Job[]){
    let reserved=this.#reserve(jobs)
    for(let pass=0;reserved.length;pass++){
      const retry:Job[]=[]
      let next=0,maxDelay=0
      const worker=async()=>{
        while(next<reserved.length){
          const r=reserved[next++], result=await this.#attempt(r)
          if("text" in result){r.job.resolve(result.text);continue}
          const e=result.failure
          if(pass===0 && this.options.retries===1 && retryable.has(e.code)){
            // Never retry earlier than Retry-After or past the request deadline.
            const delay=Math.max(e.retryAfterMs??0,20+Math.floor(this.#random()*30))
            if(Number.isFinite(delay) && delay>=0 && delay<this.deadlineAtMs-this.#now()){
              maxDelay=Math.max(maxDelay,delay);retry.push(r.job);continue
            }
          }
          r.job.reject(e)
        }
      }
      await Promise.all(Array.from({length:Math.min(this.options.parallel,reserved.length)},worker))
      reserved=this.#reserve(retry)
      if(reserved.length){
        try{ await sleep(maxDelay,this.signal);this.check() }
        catch {let code:ErrorCode="CANCELLED";try{this.check()}catch(e){code=failureCode(e)};for(const r of reserved) r.job.reject(new Fault(code));return}
      }
    }
  }
  async #attempt({job,attempt}:Reserved):Promise<Outcome>{
    try{this.check()}catch(e){return {failure:new Fault(failureCode(e))}}
    const timeoutAt=this.#now()+this.options.providerTimeoutMs
    const limit=new AbortController()
    const signal=AbortSignal.any([this.signal,limit.signal])
    const timeout=setTimeout(()=>limit.abort(new Fault("PROVIDER_TIMEOUT")),this.options.providerTimeoutMs)
    this.#peak=Math.max(this.#peak,++this.#active)
    this.#attempts++
    if(this.#phase)this.#phaseCounts[this.#phase]=(this.#phaseCounts[this.#phase]??0)+1
    this.#emit("provider_started",attempt,undefined,job.p.model.id)
    try{
      const text=await job.p.complete(job.messages,{signal,maxOutputTokens:job.tokens,
        onBytes:n=>{if(Number.isSafeInteger(n)&&n>=0)this.#providerBytes+=n},
        onUsage:({inputTokens,outputTokens})=>{
          this.#usageReports++
          if(Number.isSafeInteger(inputTokens)&&inputTokens!>=0) this.#observedInputTokens+=inputTokens!
          if(Number.isSafeInteger(outputTokens)&&outputTokens!>=0) this.#observedOutputTokens+=outputTokens!
        }})
      this.check()
      if(limit.signal.aborted||this.#now()>=timeoutAt)throw new Fault("PROVIDER_TIMEOUT")
      if(typeof text!=="string")throw new Fault("PROVIDER_PROTOCOL")
      if(text.length>8000||utf8Bytes(text)>16000)throw new Fault("RESPONSE_LIMIT")
      if(!text.isWellFormed()||!text.trim())throw new Fault("PROVIDER_PROTOCOL")
      this.#textBytes+=utf8Bytes(text)
      this.#emit("provider_finished",attempt,undefined,job.p.model.id)
      return {text}
    }catch(err){
      let fault=err instanceof Fault?err:new Fault("PROVIDER_FAILED")
      if(limit.signal.aborted||this.#now()>=timeoutAt) fault=new Fault("PROVIDER_TIMEOUT")
      try{this.check()}catch(e){fault=new Fault(failureCode(e))}
      this.#emit("provider_failed",attempt,fault.code,job.p.model.id)
      return {failure:fault}
    }finally{clearTimeout(timeout);this.#active--}
  }
  async drain(){while(this.#runner) await this.#runner}
  dispose(){
    if(this.#closed)return
    if(this.signal.aborted)this.#emit("request_cancelled",undefined,this.signal.reason instanceof Fault&&this.signal.reason.code==="DEADLINE"?"DEADLINE":"CANCELLED")
    this.#closed=true;clearTimeout(this.#timer);this.#controller.abort(new Fault("CANCELLED"));this.#emit("request_finished")
  }
}
