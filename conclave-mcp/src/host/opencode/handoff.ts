/** Explicit capability for an operator-controlled host. Never register as an MCP tool. */
import { MAX_DEADLINE_MS } from "../../policy.ts"
import { MAX_V2_REPLY_BYTES, resultSchema } from "../../transport/result-v2.ts"

type ModelRef = Readonly<{providerID:string;id:string}>
type Target = Readonly<{participantId:string;providerID:string;id:string}>
type SessionAPI = {switchModel?(input:{sessionID:string;model:ModelRef}, options?:{signal:AbortSignal}):Promise<unknown>
  get?(input:{sessionID:string},options?:{signal:AbortSignal}):Promise<unknown>}
type Context = {app?:{version?:string};session?:SessionAPI}
type Args = {task:string;context?:string;mode?:"debate"|"subteams"}
type Client = {callTool(request:{name:"deliberate_v2";arguments:Args},schema:undefined,options:{signal:AbortSignal}):Promise<unknown>}
export type Confirmation = Readonly<{sessionID:string;requestId:string;participantId:string;model:ModelRef}>
type Options = {enabled?:boolean;targets?:readonly Target[];clientForSession?:(sessionID:string)=>Client
  authorize?:(target:Confirmation,signal:AbortSignal)=>Promise<boolean>}
export type HandoffStatus = "applied_next_turn" | "disabled" | "unsupported" | "invalid_policy" | "no_candidate" |
  "unmapped" | "denied" | "cancelled" | "wrong_session" | "expired" | "host_unconfirmed" | "call_failed" | "busy" | "replayed"
const lifetime=120_000, replayWindow=300_000
const record = (v:unknown):v is Record<string,unknown> => v!==null && typeof v==="object" && !Array.isArray(v)
const id = (v:unknown,max:number,slash=false):v is string => typeof v==="string" && v.length>0 && v.length<=max &&
  !(slash ? /[^A-Za-z0-9_.:/-]/ : /[^A-Za-z0-9_.:-]/).test(v)
const no = (status:HandoffStatus,reply:unknown=undefined) => ({reply,target:null,apply:async(_sessionID:string,_signal:AbortSignal)=>status})

function exactResult(reply:unknown) {
  if(!record(reply) || (reply.isError!==undefined && reply.isError!==false) || !Array.isArray(reply.content) || reply.content.length!==1) return
  const block=reply.content[0]
  if(!record(block) || block.type!=="text" || typeof block.text!=="string" || block.text.length>MAX_V2_REPLY_BYTES ||
      Buffer.byteLength(block.text,"utf8")>MAX_V2_REPLY_BYTES) return
  const parsed=resultSchema.safeParse(reply.structuredContent)
  if(!parsed.success || block.text!==JSON.stringify(reply.structuredContent)) return
  return parsed.data
}

/** This object belongs to a trusted location/session controller, never a model.
 * There is no receive(JSON) API: the prebound client executes exactly the fixed
 * tool and correlates its own JSON-RPC response. No call is made on construction. */
export function createOpenCodeHandoff(ctx:Context, options:Options={}) {
  const pending=new Map<string,{ticket:symbol;until:number}>(), recent=new Map<string,number>(), targets=new Map<string,ModelRef>()
  const {authorize,clientForSession}=options
  let blocked:HandoffStatus|undefined
  if(options.enabled!==true) blocked="disabled"
  else if(ctx.app?.version!=="2.6.7" || typeof ctx.session?.switchModel!=="function" || typeof ctx.session?.get!=="function") blocked="unsupported"
  else if(typeof authorize!=="function" || typeof clientForSession!=="function" ||
      !Array.isArray(options.targets) || !options.targets.length || options.targets.length>8) blocked="invalid_policy"
  if(!blocked) for(const t of options.targets!) {
    if(!record(t) || !id(t.participantId,80) || !id(t.providerID,80) || !id(t.id,200,true) || targets.has(t.participantId)) {
      blocked="invalid_policy"; break
    }
    targets.set(t.participantId,Object.freeze({providerID:t.providerID,id:t.id}))
  }
  return {
    // Only an explicit owner request for a NEW deliberation may call this.
    async deliberate(sessionID:string,args:Args,callSignal:AbortSignal) {
      if(blocked) return no(blocked)
      if(!id(sessionID,160)) return no("wrong_session")
      if(!callSignal || callSignal.aborted) return no("cancelled")
      // The deliberation has its own time limit. The operator's window opens with the answer.
      const now=performance.now(), ticket=Symbol(), entry={ticket,until:now+MAX_DEADLINE_MS+lifetime}
      for(const [k,v] of pending) if(v.until<=now) pending.delete(k)
      for(const [k,v] of recent) if(v<=now) recent.delete(k)
      if((pending.size>=64 && !pending.has(sessionID)) || recent.size>=256) return no("busy")
      pending.set(sessionID,entry)
      const live=()=>pending.get(sessionID)?.ticket===ticket && performance.now()<entry.until
      const forget=()=>{if(pending.get(sessionID)?.ticket===ticket)pending.delete(sessionID)}
      const fail=(status:HandoffStatus,reply:unknown=undefined)=>{forget();return no(status,reply)}
      let reply:unknown
      try {
        const client=clientForSession!(sessionID)
        reply=await client.callTool({name:"deliberate_v2",arguments:{task:args.task,
          ...(args.context===undefined?{}:{context:args.context}),...(args.mode===undefined?{}:{mode:args.mode})}},undefined,{signal:callSignal})
      }catch{return fail(callSignal.aborted?"cancelled":"call_failed")}
      const result=exactResult(reply)
      // Remember valid late replies too: a stale, cancelled or superseded ticket
      // must not make its request ID reusable in another session.
      const duplicate=result && recent.has(result.requestId)
      if(result && !duplicate && recent.size<256) recent.set(result.requestId,performance.now()+replayWindow)
      if(callSignal.aborted) return fail("cancelled",reply)
      if(!live()) return fail("expired",reply)
      entry.until=performance.now()+lifetime
      if(!result) return fail("no_candidate",reply)
      if(duplicate) return fail("replayed",reply)
      if(!recent.has(result.requestId)) return fail("busy",reply)
      const rec=result.recommendation
      if(result.coverage!=="complete" || result.decision!=="consensus" || !result.converged || result.stopReason!=="quorum" ||
        result.error!==null || !rec || rec.confidence!=="quorum" || !rec.proposal.trim() || !rec.rationale.trim()) return fail("no_candidate",reply)
      const model=targets.get(rec.participantId)
      if(!model) return fail("unmapped",reply)
      const target:Confirmation=Object.freeze({sessionID,requestId:result.requestId,participantId:rec.participantId,model})
      let used=false
      return {reply,target,
        async apply(activeSessionID:string,actionSignal:AbortSignal):Promise<HandoffStatus> {
          if(used || !live()) return "expired"
          used=true
          try {
            if(activeSessionID!==sessionID) return "wrong_session"
            if(!actionSignal || actionSignal.aborted || callSignal.aborted) return "cancelled"
            const expired=AbortSignal.timeout(Math.max(1,Math.ceil(entry.until-performance.now())))
            const signal=AbortSignal.any([actionSignal,callSignal,expired])
            let halt!:()=>void
            const halted=new Promise<boolean>(resolve=>{halt=()=>resolve(false);signal.addEventListener("abort",halt,{once:true})})
            let ok=false
            try {ok=(await Promise.race([halted,authorize!(target,signal)]))===true} catch {}
            finally {signal.removeEventListener("abort",halt)}
            if(actionSignal.aborted || callSignal.aborted) return "cancelled"
            if(!live() || expired.aborted) return "expired"
            if(!ok) return "denied"
            // After dispatch, a cancelled or ambiguous result is not a rollback.
            try {
              const ack=await ctx.session!.switchModel!({sessionID,model},{signal})
              if(ack!==undefined || signal.aborted || !live()) return "host_unconfirmed"
              const state=await ctx.session!.get!({sessionID},{signal})
              if(signal.aborted || !live() || !record(state) || state.id!==sessionID || !record(state.model) ||
                  state.model.providerID!==model.providerID || state.model.id!==model.id) return "host_unconfirmed"
              return "applied_next_turn"
            }catch{return "host_unconfirmed"}
          } finally {forget()}
        }}
    },
  }
}
