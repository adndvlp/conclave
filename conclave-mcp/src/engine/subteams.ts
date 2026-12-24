import { RequestScope, isCut } from "../policy.ts"
import type { ErrorCode } from "../policy.ts"
import { publicDescriptor } from "../domain/descriptor.ts"
import { INSTRUCTIONS, prompt, transcriptTracker } from "../prompts.ts"
import { compareId, livePlans, majority, readBallot, resolveRound, strongest } from "../domain/ballot.ts"
import type { BallotRound, Candidate, Coverage, Decision, Proposal, StopReason, Turn } from "../domain/ballot.ts"
import { formTeams, readFormation, readGlobal, synthesisSnapshot } from "../domain/teams.ts"
import type { Break, Split, TeamPlan } from "../domain/teams.ts"
import type { ModelMessage, Participant, SubTeam } from "../schema.ts"
import type { BreakingProgressCallback, ParticipantResult, RoundSignal, runDebate } from "../debate.ts"

type Ask = (p:Participant, messages:()=>ModelMessage[], opts:{round:number;maxOutputTokens:number;scope:RequestScope;onChunk?:(name:string,text:string)=>void})=>Promise<ParticipantResult>
type Failure = {participantId:string;round:number;phase:"formation"|"local"|"global"|"debate";teamId?:string;code:ErrorCode}
type Broadcast = {id:string;fromTeam:string;actorId:string;globalRound:number;message:string}
type Issue = {id:string;actorId:string;kind:"QUESTION"|"CHALLENGE";text:string}
type Local = TeamPlan & SubTeam & { deliveredBroadcastIds:string[]; pendingBroadcastIds:string[]; reviewedBroadcastIds:string[]; members:Participant[]; proposals:Proposal[]; best:ReturnType<typeof resolveRound>; candidate:Candidate|null; ballots:BallotRound[]; issues:Issue[];progress:RoundSignal[] }
type Snapshot = {id:string;text:string}
type GlobalRound = {round:number;snapshot:Snapshot;electorate:string[];quorum:number;votes:{teamId:string;actorId:string;synthesisId:string}[]}
type Inputs = {participants:Participant[]; task:string; initialThread:string; maxRounds:number; minRounds:number; maxSubTeams:number; globalRoundInterval:number; maxGlobalRounds:number;
  onProgress?:BreakingProgressCallback; onParticipantChunk?:(name:string,text:string,round:number)=>void; scope:RequestScope; context?:string}
export async function coordinateTeams(args:Inputs, ask:Ask, flat:typeof runDebate) {
  const {task,initialThread,maxRounds,minRounds,maxSubTeams,globalRoundInterval,maxGlobalRounds,onProgress,onParticipantChunk,scope}=args
  if(!Number.isInteger(globalRoundInterval)||globalRoundInterval<1||globalRoundInterval>4) throw new Error("Invalid global round interval")
  if(!Number.isInteger(maxRounds)||maxRounds<2||maxRounds>4||!Number.isInteger(minRounds)||minRounds<2||minRounds>maxRounds) throw new Error("Invalid local round bounds")
  if(!Number.isInteger(maxGlobalRounds)||maxGlobalRounds<1||maxGlobalRounds>4) throw new Error("Invalid global round bound")
  if(!Number.isInteger(maxSubTeams)||maxSubTeams<2||maxSubTeams>4) throw new Error("Invalid subteam count")
  const members=[...args.participants].sort((a,b)=>compareId(a.model.id,b.model.id))
  const roster=members.map(p=>p.model), byId=new Map(members.map(p=>[p.model.id,p]))
  // Snapshot once per run; order is the deterministic actor ID order above.
  const profiles=roster.map(publicDescriptor), profilesById=new Map(profiles.map(m=>[m.id,m]))
  const failures:Failure[]=[], localBallots:(BallotRound & {teamId:string})[]=[], globalBallots:GlobalRound[]=[]
  const history = transcriptTracker()
  let usableTurns=0, thread=history.append("",initialThread)
  const formationVotes=new Map<string,Break|Split>()
  // Remaining local and global rounds at the start of a phase, all members speaking.
  let ahead=1+maxRounds+maxGlobalRounds
  const invoke=async(p:Participant,phase:Failure["phase"],instructions:string,data:object,round:number)=>{
    const {thread:history,...fields}=data as Record<string,unknown>
    return ask(p,()=>prompt(instructions,task,{phase,self:p.model.id,...fields},{thread:typeof history==="string"?history:undefined,context:args.context,model:p.model}),
      {round,scope,maxOutputTokens:scope.turnTokens(p,members.length*ahead),onChunk:onParticipantChunk?(name,text)=>onParticipantChunk(name,text,round):undefined})
  }
  function record(r:ParticipantResult,phase:Failure["phase"],round:number,valid:boolean,teamId?:string){
    // A real split preserves validated team assignments as useful intermediate
    // work. A rejected formation never upgrades the effective flat decision below.
    if(r.error===undefined && valid) usableTurns++
    if(r.error!==undefined||!valid){
      const code=r.error??"INVALID_SIGNAL"
      failures.push({phase,round,teamId,participantId:r.participant.model.id,code})
      scope.rejected(code)
    }
  }
  function shown(r:ParticipantResult){return r.error!==undefined?`[${r.error}]`:r.text}
  function usable(r:ParticipantResult){return r.error===undefined}
  scope.phaseStarted("formation",0)
  const start=await Promise.all(members.map(p=>invoke(p,"formation",INSTRUCTIONS.formation,
    {roster:profiles,quorum:majority(roster.length),maxTeams:Math.min(maxSubTeams,Math.floor(roster.length/2))},0)))
  scope.halted()
  for(const r of start){
    const b=usable(r)?readFormation(r.text,roster):null
    record(r,"formation",0,!!b)
    if(b&&b.type!=="PASS")formationVotes.set(r.participant.model.id,b)
    thread=history.append(thread,`\n[FORMATION][${r.participant.model.id}]: ${shown(r)}\n`)
  }
  scope.roundFinished()
  const formationBallot = { round:0, electorate:roster.map(m=>m.id), quorum:majority(roster.length),
    // The team a member drew itself into; a division that forgot its author names none.
    votes:[...formationVotes].map(([actorId,b])=>({actorId,team:b.type==="BREAK"?b.team:b.teams.find(t=>t.members.includes(actorId))?.team??""})) }
  const plan=formTeams(roster,formationVotes,maxSubTeams)
  if(!plan.ok){
    thread=history.append(thread,`\n[FALLBACK: ${plan.reason}]\n`)
    const result=await flat(members,task,thread,maxRounds,minRounds,1,1,undefined,onParticipantChunk,scope.signal,scope,args.context)
    const coverage:Coverage=result.coverage==="failed"?"failed":failures.length?"partial":result.coverage
    return {...result, formationBallot, transcriptTruncated:result.transcriptTruncated||history.truncated, requestedMode:"subteams" as const,effectiveMode:"debate" as const,fallbackReason:plan.reason,coverage,
      failures:[...failures,...result.failures.map(f=>({...f,phase:"debate" as const}))],globalRounds:0,subTeams:[],subTeamImplementers:[],uncoveredTeams:[],localBallots,globalBallots}
  }
  const teams:Local[]=plan.teams.map(t=>({...t,members:t.memberIDs.map(id=>byId.get(id)!),status:"working",rounds:0,
    thread:"",crossTeamMessages:[],deliveredBroadcastIds:[],pendingBroadcastIds:[],reviewedBroadcastIds:[],proposals:[],candidate:null,
    best:resolveRound(t.memberIDs.map(id=>byId.get(id)!.model),[],[],0,false),ballots:[],issues:[],progress:[]}))
  const broadcasts:Broadcast[]=[]
  let cycle=0, consensus=false, uncoveredTeams=teams.map(t=>t.id), stopped=scope.halted()
  // Without a final ratified snapshot the team plans are still worth returning together.
  const synthesisText=()=>JSON.stringify(teams.map(t=>({teamId:t.id,focus:t.focus,
    origin:t.proposerIDs,members:t.memberIDs,locallyApproved:t.status==="done",
    candidate:t.candidate&&{proposalId:t.candidate.proposalId,text:t.candidate.proposal,author:t.candidate.participantId},
    issues:t.issues.map(i=>({...i,text:i.text.slice(0,256)})),broadcasts:broadcasts.filter(b=>b.fromTeam===t.id)})))
  let eligible:Local[]=[]
  const report=()=>onProgress?.(teams.map(t=>({id:t.id,name:t.name,status:t.status,round:t.rounds,signals:[...t.progress]})),globalBallots.length)
  for(let round=1;round<=maxRounds&&!consensus&&!stopped;round++){
    scope.phaseStarted("local",round)
    ahead=(maxRounds-round+1)+(maxGlobalRounds-globalBallots.length)
    cycle=round
    const resultSets=await Promise.all(teams.map(t=>{
      t.progress=[]
      if(t.status==="done") return []
      const messages=broadcasts.filter(b=>b.fromTeam!==t.id)
      t.deliveredBroadcastIds=messages.map(m=>m.id)
      return Promise.all(t.members.map(p=>invoke(p,"local",t.rounds?INSTRUCTIONS.localDeciding:INSTRUCTIONS.localOpening,
        {teamId:t.id,focus:t.focus,roster:t.memberIDs.map(id=>profilesById.get(id)!),round,plannedRounds:maxRounds,quorum:majority(t.members.length),
          visibleProposals:livePlans(t.proposals),thread:t.thread,messages},round)))
    }))
    const haltedLocal=scope.halted()
    for(const [idx,rows] of resultSets.entries()){
      const t=teams[idx], visible=livePlans(t.proposals); if(!rows.length) continue
      const turns:Turn[]=[]
      t.rounds++
      for(const r of rows){
        const m=r.participant.model
        const s=usable(r)?readBallot(r.text,t.rounds,m.id,t.members.map(p=>p.model),visible):null
        record(r,"local",round,!!s,t.id)
        if(s?.type==="CHALLENGE"||s?.type==="QUESTION")t.issues.push({id:`${m.id}:${round}:issue`,actorId:m.id,kind:s.type,text:s.reason})
        turns.push({actorId:m.id,signal:s,error:r.error})
        t.progress.push({model:m.name,text:shown(r),signal:s?.type??"INVALID_OR_FAILED"})
        t.thread=history.append(t.thread,`\n[${m.id}]: ${shown(r)}\n`)
      }
      const res=resolveRound(t.members.map(p=>p.model),visible,turns,t.rounds,t.rounds>=minRounds&&!rows.some(isCut))
      t.best=strongest(t.best,res)
      t.proposals.push(...res.proposals.filter(p=>p.round===t.rounds)); t.candidate=t.best.recommendation; t.ballots.push(res.ballots)
      localBallots.push({...res.ballots,teamId:t.id})
      if(res.decision==="consensus"){
        t.status="done"
        // This decision used a fresh immutable local snapshot containing every delivered issue.
        t.reviewedBroadcastIds=[...t.deliveredBroadcastIds]
        t.pendingBroadcastIds=t.pendingBroadcastIds.filter(id=>!t.reviewedBroadcastIds.includes(id))
      }
    }
    scope.roundFinished()
    await report()
    if(resultSets.flat().some(isCut)){stopped=haltedLocal;break}
    stopped=scope.halted()
    if(stopped)break
    if(round%globalRoundInterval!==0&&round!==maxRounds) continue
    // Reserve the last global snapshot for an elected team or the final cycle.
    if(globalBallots.length+1===maxGlobalRounds && round<maxRounds && teams.some(t=>t.status!=="done")) continue
    const g=globalBallots.length+1
    scope.phaseStarted("global",g)
    ahead=(maxRounds-round)+(maxGlobalRounds-g+1)
    const synthesis=synthesisSnapshot(g,synthesisText())
    const snapshot:GlobalRound={round:g,snapshot:synthesis,electorate:teams.map(t=>t.id),quorum:majority(teams.length),votes:[]}
    globalBallots.push(snapshot)
    // Teams without local consensus may send observations, never a ratification.
    const speakers=teams.flatMap(t=>(t.status==="done"&&t.candidate?[byId.get(t.candidate.participantId)!]:t.members).map(p=>({p,t})))
    const rs=await Promise.all(speakers.map(({p,t})=>invoke(p,"global",INSTRUCTIONS.global,
      {globalRound:g,roster:profiles,teamId:t.id,representative:t.status==="done"?t.candidate?.participantId:null,synthesis},g)))
    const haltedGlobal=scope.halted(), cut=rs.some(isCut)
    eligible=[]
    for(const t of teams)t.progress=[]
    let objection=false
    for(const [i,r] of rs.entries()){
      const {t,p}=speakers[i]
      const s=usable(r)?readGlobal(r.text,synthesis.id):null
      const rep=t.status==="done" && t.candidate?.participantId===p.model.id
      const observerPass=!rep && usable(r) && readFormation(r.text,roster)?.type==="PASS"
      const allowed=observerPass || (!!s&&(s.type==="BROADCAST"||rep))
      record(r,"global",g,allowed,t.id)
      t.progress.push({model:p.model.name,signal:allowed?(s?.type??"PASS"):"INVALID_OR_FAILED",text:shown(r)})
      thread=history.append(thread,`\n[GLOBAL:${g}][${t.id}][${p.model.id}]: ${shown(r)}\n`)
      if(!allowed||!s)continue
      if(rep)eligible.push(t)
      if(s.type==="BROADCAST"){
        broadcasts.push({id:`broadcast:${g}:${p.model.id}`,fromTeam:t.id,actorId:p.model.id,globalRound:g,message:s.message})
        objection=true
      }else if(rep&&s.approved){
        snapshot.votes.push({teamId:t.id,actorId:p.model.id,synthesisId:synthesis.id})
      }
    }
    // Apply outgoing messages only after reducing the entire global snapshot;
    // an earlier speaker must not revoke another speaker's vote mid-round.
    for(const msg of broadcasts.filter(m=>m.globalRound===g)){
      for(const target of teams.filter(t=>t.id!==msg.fromTeam)){
        target.crossTeamMessages.push(msg)
        target.pendingBroadcastIds.push(msg.id)
        target.status="working"
      }
    }
    eligible=eligible.filter(t=>t.status==="done" && !t.pendingBroadcastIds.length)
    uncoveredTeams=teams.filter(t=>!eligible.includes(t)).map(t=>t.id)
    consensus=!cut&&uncoveredTeams.length===0&&!objection&&snapshot.votes.length>=snapshot.quorum
    scope.roundFinished()
    await report()
    if(cut){stopped=haltedGlobal;break}
    if(globalBallots.length>=maxGlobalRounds) break
    if(!consensus&&round<maxRounds)stopped=scope.halted()
  }
  // A phase cut short leaves no fresh global decision, only the plans themselves.
  if(stopped){eligible=[];uncoveredTeams=teams.map(t=>t.id)}
  const last=globalBallots.at(-1), text=consensus&&last?last.snapshot.text:synthesisText()
  const synthesis=last?.snapshot.text===text?last.snapshot:synthesisSnapshot(globalBallots.length,text)
  const votes=last?.snapshot===synthesis?last.votes:[]
  const voted=(t:Local)=>Number(votes.some(v=>v.teamId===t.id))
  const lead=teams.filter(t=>t.candidate).toSorted((a,b)=>voted(b)-voted(a)||Number(b.status==="done")-Number(a.status==="done")||
    compareId(a.candidate!.participantId,b.candidate!.participantId))[0]?.candidate
  if(stopped==="deadline"&&!lead)scope.check()
  scope.halted()
  const candidate:Candidate|null=lead?{participantId:lead.participantId,displayName:lead.displayName,proposalId:synthesis.id,proposal:synthesis.text,
    confidence:consensus?"quorum":"provisional",
    rationale:`${votes.length}/${teams.length} teams ratified ${synthesis.id}; quorum ${majority(teams.length)}. Uncovered: ${uncoveredTeams.join(", ")||"none"}. Pending broadcasts: ${teams.flatMap(t=>t.pendingBroadcastIds.map(id=>t.id+"/"+id)).join(", ")||"none"}.`}:null
  for(const t of teams)if(t.status!=="done"||uncoveredTeams.includes(t.id))t.status="blocked"
  await report()
  scope.halted()
  const subTeamImplementers=teams.filter(t=>t.candidate?.confidence==="quorum"&&t.status==="done").map(t=>({
    subTeamId:t.id,subTeamName:t.name,focus:t.focus,thread:t.thread,memberIDs:t.memberIDs,implementer:byId.get(t.candidate!.participantId)!}))
  const decision:Decision=consensus?"consensus":candidate?"best_effort":"none"
  const coverage:Coverage=stopped?"partial":usableTurns===0?"failed":failures.length||uncoveredTeams.length?"partial":"complete"
  const stopReason:StopReason=stopped??(consensus?"quorum":coverage==="failed"?"failed":candidate?"round_limit":"no_eligible")
  return {formationBallot,requestedMode:"subteams" as const,effectiveMode:"subteams" as const,fallbackReason:null,
    decision,coverage,stopReason,recommendation:candidate,implementer:candidate?byId.get(candidate.participantId)!:null,
    orderedParticipants:eligible.map(t=>byId.get(t.candidate!.participantId)!),converged:consensus,rounds:cycle,
    globalRounds:globalBallots.length,subTeamImplementers,uncoveredTeams,localBallots,globalBallots,failures,
    subTeams:teams.map(({members,proposals,progress,ballots,issues,candidate,best,...rest})=>rest),
    ...history.finish(thread+teams.map(t=>`\n=== ${t.name} ===\n${t.thread}`).join(""))}
}
