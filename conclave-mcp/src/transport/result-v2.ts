/** Versioned public MCP projection. Never spread participants, config, transport
 * exceptions, provider responses/usage objects, raw policy events or credentials
 * across this boundary. Decisions and ballots come from the engine, not text. */
import { z } from "zod/v4"
import type { BreakingTeamsResult, DebateResult } from "../debate.ts"
import { clip } from "../domain/ballot.ts"
import { ERROR_CODES, Fault, MAX_RESERVED_TOKENS, truncateUtf8 } from "../policy.ts"
import type { ErrorCode, PolicyEvent, RequestScope } from "../policy.ts"
import { providersFailed } from "./errors.ts"

const strings = (max:number) => z.string().max(max)
const integer = (max:number) => z.number().int().min(0).max(max)
const id = z.string().min(1).max(80)
const proposalId = z.string().min(1).max(128)
const mode = z.enum(["debate","subteams"])
const phase = z.enum(["debate","formation","local","global"])
const code = z.enum(ERROR_CODES)
const eventType = z.enum(["request_started","phase_started","round_finished","vote_rejected","provider_started",
  "provider_finished","provider_failed","budget_exhausted","request_cancelled","request_finished"])
const traceEntry = z.strictObject({type:eventType,offsetMs:z.number().nonnegative(),phase:phase.optional(),
  round:integer(4).optional(),attempt:integer(72).optional(),code:code.optional(),participantId:id.optional()})
const vote = z.union([
  // No reason: the vote is the act of proposing, or the reply had to be shortened.
  z.strictObject({actorId:id,kind:z.enum(["own","external"]),proposalId,reason:strings(1000).optional()}),
  z.strictObject({actorId:id,kind:z.literal("split"),team:strings(64)}),
  z.strictObject({actorId:id,kind:z.literal("team"),teamId:id,synthesisId:proposalId,approvedBy:z.array(id).min(1).max(8)}),
])
const ballot = z.strictObject({phase,round:integer(4),teamId:id.optional(),synthesisId:proposalId.optional(),
  eligible:z.array(id).min(2).max(8),quorum:integer(8),votes:z.array(vote).max(8)})
const candidate = z.strictObject({participantId:id,displayName:strings(144),proposalId,proposal:strings(32768),
  rationale:strings(32768),confidence:z.enum(["provisional","quorum"])})
const proposal = z.strictObject({proposalId,participantId:id,round:integer(4),teamId:id.optional(),text:strings(4000)})
const consideration = z.strictObject({participantId:id,phase,round:integer(4),teamId:id.optional(),proposalId:proposalId.optional(),
  kind:z.enum(["QUESTION","CHALLENGE","BUILD","SYNTHESIZE","EXTEND","BROADCAST"]),text:strings(1000)})
const failure = z.strictObject({participantId:id,phase,round:integer(4),code,status:integer(999).optional(),teamId:id.optional()})
export const resultSchema = z.strictObject({
  schemaVersion:z.literal(2),requestId:z.uuid(),requestedMode:mode,effectiveMode:mode.nullable(),
  coverage:z.enum(["complete","partial","failed"]),decision:z.enum(["consensus","best_effort","none"]),
  stopReason:z.enum(["quorum","round_limit","no_eligible","failed","budget_exhausted","cancelled","deadline"]),
  converged:z.boolean(),recommendation:candidate.nullable(),
  rounds:z.strictObject({planned:integer(4),run:integer(4),global:integer(4)}),
  ballots:z.array(ballot).max(21),proposals:z.array(proposal).max(32),considerations:z.array(consideration).max(64),failures:z.array(failure).max(80),
  budget:z.strictObject({calls:integer(72),reservedTokens:integer(MAX_RESERVED_TOKENS),durationMs:z.number().nonnegative(),
    peakConcurrency:integer(8),usageReports:integer(72),observedTokens:z.number().int().nonnegative().optional()}),
  subteams:z.array(z.strictObject({id,focus:strings(400),name:strings(64),status:z.enum(["working","done","blocked"]),
    memberIds:z.array(id).min(2).max(8)})).max(4),
  fallbackReason:z.enum(["no_split_majority","invalid_team_count","conflicting_focus","conflicting_invites","undersized_team","too_few_members"]).nullable(),
  trace:z.array(traceEntry).max(256),transcript:strings(24_000),truncated:z.boolean(),
  error:z.strictObject({code,message:strings(4096)}).nullable(),
})
type V2 = z.infer<typeof resultSchema>
export type Mode = z.infer<typeof mode>
type Result = DebateResult | BreakingTeamsResult
type Trace = V2["trace"]
const MAX_TRACE = 256
export const MAX_V2_REPLY_BYTES = 256 * 1024 // both structured and escaped JSON-in-text copies
// Keep request_finished if the ring fills. Never retain arbitrary event payloads.
export function traceCollector() {
  const entries:Trace = []
  let clipped = false
  return { entries,get clipped(){return clipped}, event(e:PolicyEvent) {
    const item = {type:e.type,offsetMs:Math.floor(e.offsetMs),phase:e.phase,round:e.round,attempt:e.attempt,code:e.code,participantId:e.participantId}
    if(entries.length<MAX_TRACE) entries.push(item)
    else {clipped = true; if(e.type==="request_finished") entries[MAX_TRACE-1]=item}
  }}
}
export type Context = { requested:Mode; requestId:string; startedAt:number; planned:number;
  scope?:RequestScope; log:ReturnType<typeof traceCollector> }

function base(c:Context):V2 {
  const stats = c.scope?.summary(), durationMs = Math.max(0,Math.floor(performance.now()-c.startedAt))
  return {schemaVersion:2,requestId:stats?.requestId??c.requestId,requestedMode:c.requested,effectiveMode:null,
    coverage:"failed",decision:"none",stopReason:"failed",converged:false,recommendation:null,
    rounds:{planned:c.planned,run:0,global:0},ballots:[],proposals:[],considerations:[],failures:[],subteams:[],fallbackReason:null,
    budget:{calls:stats?.attempts??0,reservedTokens:stats?.reservedTokens??0,durationMs,
      peakConcurrency:stats?.peakConcurrency??0,usageReports:stats?.usageReports??0,
      ...(stats?.usageReports ? {observedTokens:stats.observedInputTokens+stats.observedOutputTokens} : {})},
    trace:c.log.entries.length?[...c.log.entries]:[{type:"request_started",offsetMs:0},{type:"request_finished",offsetMs:durationMs}],
    transcript:"",truncated:c.log.clipped,error:null}
}
function transport(data:V2) {
  return {...(data.error ? {isError:true} : {}),structuredContent:data,content:[{type:"text" as const,text:JSON.stringify(data)}]}
}
export function errorV2(c:Context,code:ErrorCode,message:string) {
  const data = base(c)
  // A fatal interruption returns no invented ballot or candidate. Preserve counters
  // for finished rounds; any interrupted round only appears as started in the trace.
  for (const e of data.trace) {
    if(e.type==="phase_started" && e.phase && e.phase!=="formation") data.effectiveMode=e.phase==="debate"?"debate":"subteams"
    if(e.type==="round_finished" && e.round!==undefined && e.phase && e.phase!=="formation")
      if(e.phase==="global") data.rounds.global=Math.max(data.rounds.global,e.round)
      else data.rounds.run=Math.max(data.rounds.run,e.round)
  }
  data.error={code,message}
  data.stopReason=code==="DEADLINE"?"deadline":code==="CANCELLED"?"cancelled":code==="BUDGET_EXHAUSTED"?"budget_exhausted":"failed"
  return transport(data)
}

export function projectV2(c:Context,r:Result) {
  const data=base(c), teams="effectiveMode" in r ? r : null
  data.effectiveMode=teams?.effectiveMode??"debate"
  data.fallbackReason=teams?.fallbackReason??null
  data.coverage=r.coverage
  data.decision=r.decision
  data.stopReason=r.stopReason
  data.converged=r.decision==="consensus"
  const rec=r.recommendation
  data.recommendation=rec&&{participantId:rec.participantId,displayName:rec.displayName,proposalId:rec.proposalId,
    proposal:rec.proposal,rationale:rec.rationale,confidence:rec.confidence}
  data.rounds={planned:c.planned,run:r.rounds,global:teams?.globalRounds??0}
  data.failures=r.failures.map(f=>({participantId:f.participantId,round:f.round,code:f.code,...(f.status===undefined?{}:{status:f.status}),
    phase:"phase" in f?f.phase:"debate",...("teamId" in f && f.teamId ? {teamId:f.teamId} : {})}))
  if (teams) {
    const f=teams.formationBallot
    if(f) data.ballots.push({phase:"formation",round:f.round,eligible:f.electorate,quorum:f.quorum,
      votes:f.votes.map(v=>({kind:"split",actorId:v.actorId,team:v.team}))})
    data.subteams=teams.subTeams.map(t=>({id:t.id,name:t.name,focus:t.focus,status:t.status,memberIds:t.memberIDs}))
  }
  for(const b of ("ballots" in r?r.ballots:r.localBallots)) {
    const local="teamId" in b && typeof b.teamId==="string"
    data.ballots.push({phase:local?"local":"debate",round:b.round,...(local?{teamId:b.teamId as string}:{}),
      eligible:b.electorate,quorum:b.quorum,votes:b.votes.map(v=>({kind:v.kind,actorId:v.actorId,proposalId:v.proposalId,...(v.reason===undefined?{}:{reason:v.reason})}))})
  }
  for(const b of teams?.globalBallots??[]) data.ballots.push({phase:"global",round:b.round,
    synthesisId:b.snapshot.id,eligible:b.electorate,quorum:b.quorum,votes:b.votes.map(v=>({kind:"team",...v}))})
  const team=(x:object)=>"teamId" in x && typeof x.teamId==="string" ? {teamId:x.teamId} : {}
  data.proposals=r.proposals.map(p=>({proposalId:p.id,participantId:p.actorId,round:p.round,...team(p),text:p.text}))
  data.considerations=r.considerations.map(n=>({participantId:n.actorId,phase:"phase" in n?n.phase as "local"|"global":"debate",round:n.round,...team(n),
    ...(n.proposalId===undefined?{}:{proposalId:n.proposalId}),kind:n.kind,text:n.text}))
  if(r.coverage==="failed") {
    const effectiveFailures=data.failures.filter(f=>f.phase!=="formation")
    data.error=effectiveFailures.length && effectiveFailures.every(f=>f.code==="INVALID_SIGNAL") ?
      {code:"INVALID_SIGNAL",message:"No participant provided a usable deliberation signal."} :
      {code:"PROVIDERS_FAILED",message:providersFailed(data.failures)}
  }
  else if(!rec && r.stopReason==="budget_exhausted") data.error={code:"BUDGET_EXHAUSTED",message:"The budget ended without an eligible recommendation."}
  data.transcript=r.thread
  data.truncated ||= r.transcriptTruncated
  let reply=transport(data), allowance=Buffer.byteLength(data.transcript)
  // Never elide votes, electorate or the exact recommended plan to satisfy the byte cap.
  // The transcript goes first: everything decisive in it is also a structured field.
  while(Buffer.byteLength(JSON.stringify(reply))>MAX_V2_REPLY_BYTES && allowance>0) {
    allowance=Math.floor(allowance/2)
    data.transcript=truncateUtf8(r.thread,allowance,"[Earlier transcript truncated]\n")
    data.truncated=true
    reply=transport(data)
  }
  for(const shorten of [
    ()=>{data.trace=data.trace.filter(e=>!e.type.startsWith("provider_") && e.type!=="vote_rejected")},
    ()=>{for(const p of data.proposals)p.text=clip(p.text,600)},
    ()=>{for(const n of data.considerations)n.text=clip(n.text,300)},
    ()=>{for(const b of data.ballots)for(const v of b.votes)if("reason" in v&&v.reason!==undefined)v.reason=clip(v.reason,120)},
    ()=>{data.proposals=[]},
  ]){
    if(Buffer.byteLength(JSON.stringify(reply))<=MAX_V2_REPLY_BYTES)return reply
    shorten();data.truncated=true;reply=transport(data)
  }
  if(Buffer.byteLength(JSON.stringify(reply))>MAX_V2_REPLY_BYTES) throw new Fault("RESPONSE_LIMIT")
  return reply
}
