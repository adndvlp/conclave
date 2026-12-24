import test from "node:test"
import assert from "node:assert/strict"
import { runBreakingTeams } from "../src/debate.ts"
import { formTeams, readFormation, readGlobal } from "../src/domain/teams.ts"
import { wire } from "./fixtures/ballots.mjs"

const ids=["A","B","C","D","E","F"]
const roster=ids.map(id=>({id,name:id+" UI"}))
const split=(team,invites=[])=>({type:"BREAK",team,focus:"Focus "+team,invites})
test("FR06: formation is a fixed explicit majority; invites are exact and claims cannot duplicate membership",()=>{
  const run=(entries, actors=roster)=>formTeams(actors,new Map(entries),3)
  const x=split("x"), y=split("y")
  assert.equal(run([["A",x],["B",x],["C",y]]).reason,"no_split_majority")
  assert.equal(readFormation(wire(split("x",["A UI"])),roster),null)
  assert.equal(readFormation(wire(split("x",["FAKE"])),roster),null)
  assert.equal(readFormation("BREAK:x:task:A\nPASS",roster),null)
  assert.equal(readFormation(wire({...x,extra:true}),roster),null)
  assert.equal(run([["A",split("x",["E"])],["B",x],["C",split("y",["E"])],["D",y]]).reason,"conflicting_invites")
  assert.equal(run([["A",x],["B",{...x,focus:"other"}],["C",y],["D",y]]).reason,"conflicting_focus")
  const choices=[["A",split("x",["D"])],["B",x],["C",y],["D",y]]
  const r=run(choices)
  assert.deepEqual(r,run(choices.toReversed(),roster.toReversed()))
  assert.deepEqual(r.teams.map(t=>t.memberIDs),[["A","B","E"],["C","D","F"]])
})

test("FR06: invalid or stale synthesis reference and unconfirmed scope never ratify",()=>{
  const id="synthesis:2"
  for(const s of ["PASS:synthesis:2",wire({type:"PASS",synthesisId:"earlier",approved:true}),wire({type:"PASS",synthesisId:id}),wire({type:"PASS",synthesisId:id,approved:true,extra:1}),"BROADCAST:issue\n"+wire({type:"PASS",synthesisId:id,approved:true})]) assert.equal(readGlobal(s,id),null)
  assert.equal(readGlobal(wire({type:"PASS",synthesisId:id,approved:false}),id).approved,false)
  assert.equal(readGlobal(wire({type:"PASS",synthesisId:id,approved:false,reason:" order "}),id).reason,"order")
  // An abstention is a valid reply, never an approval.
  for(const s of ["PASS",wire({type:"PASS"})]) assert.deepEqual(readGlobal(s,id),{type:"PASS"})
})

function groupFixture({blocked=false, stale=false, capture=[]}={}){
  return ids.map((id,index)=>({
    model:{id,name:"User "+id,providerID:"test"},
    async complete(messages){
      const x=JSON.parse(messages[1].content),pair=Math.floor(index/2),lead=ids[pair*2]
      if(x.phase==="formation")return wire(split("scope-"+pair))
      if(x.phase==="local"){
        capture.push({id,...x})
        if(blocked&&pair===2)return wire({type:"PASS"})
        if(x.round===1)return index%2===0 ? wire({type:"PROPOSE",text:"Proposal "+id}):wire({type:"QUESTION",reason:"Check "+id})
        return wire({type:index%2===0?"LEAD":"SUPPORT",proposalId:lead+":1:1",reason:"evidence"})
      }
      if(x.globalRound===1)return id==="A"?wire({type:"BROADCAST",message:"Coordinate scope"}):"PASS"
      assert.deepEqual(x.synthesis.text.match(/^## team-\d/gm),["## team-1","## team-2","## team-3"])
      if(stale && id==="A")return wire({type:"PASS",synthesisId:"synthesis:1",approved:true})
      return wire({type:"PASS",synthesisId:x.synthesis.id,approved:true})
    }
  }))
}
test("FR06: fixed representative electorate and immutable synthesis; local provenance, broadcast routing and progress",async()=>{
  const calls=[], reports=[]
  const r=await runBreakingTeams(groupFixture({capture:calls}).reverse(),"fixture","",3,2,3,1,(teams)=>reports.push(teams))
  assert.deepEqual([r.decision,r.coverage,r.globalRounds,r.effectiveMode],["consensus","complete",2,"subteams"])
  const b=r.globalBallots.at(-1)
  assert.deepEqual(b.electorate,["team-1","team-2","team-3"])
  assert.deepEqual(b.votes.map(v=>v.actorId),["A","C","E"])
  assert.ok(b.votes.every(v=>v.synthesisId===b.snapshot.id))
  assert.deepEqual(b.votes.map(v=>v.approvedBy),[["A","B"],["C","D"],["E","F"]])
  assert.match(b.snapshot.text,/^## team-1: scope-0\n\nFocus: .+\nMembers: User A, User B\nPlan A:1:1 by User A, approved by the team\n\nProposal A\n\nNotes for the other teams:\n- User A: Coordinate scope\n\n## team-2/)
  assert.equal(r.recommendation.proposal,b.snapshot.text)
  // What was asked and warned along the way stays available, with its author and phase.
  assert.deepEqual(r.considerations.map(n=>[n.actorId,n.phase,n.round,n.kind,n.text]),[["B","local",1,"QUESTION","Check B"],["D","local",1,"QUESTION","Check D"],
    ["F","local",1,"QUESTION","Check F"],["A","global",1,"BROADCAST","Coordinate scope"]])
  assert.match(r.globalBallots[0].snapshot.text,/Open issues:\n- User B \(QUESTION\): Check B/)
  assert.ok(calls.find(x=>x.id==="C"&&x.round===2).messages.some(m=>m.actorId==="A"&&m.id==="broadcast:1:A"))
  assert.equal(calls.find(x=>x.id==="A"&&x.round===2).messages.length,0)
  for(const teams of reports)for(const team of teams)for(const sig of team.signals){
    assert.ok(r.subTeams.find(t=>t.id===team.id).memberIDs.includes(sig.model.slice(5)))
  }
})
test("FR06: two ratifications out of three do not hide a blocked third team or an invalid representative",async()=>{
  for(const scenario of [{blocked:true},{stale:true}]){
    const r=await runBreakingTeams(groupFixture(scenario),"fixture")
    const b=r.globalBallots.at(-1)
    assert.equal(b.quorum,2)
    assert.equal(b.votes.length,2)
    assert.equal(r.converged,false)
    assert.equal(r.decision,"best_effort")
    assert.equal(r.recommendation.confidence,"provisional")
    const missing=scenario.blocked?"team-3":"team-1"
    assert.deepEqual(r.uncoveredTeams,[missing])
    assert.equal(r.subTeams.find(t=>t.id===missing).status,"blocked")
    assert.notEqual(r.recommendation.participantId,scenario.blocked?"E":"A")
  }
})

test("FR06: effective flat coverage is failed after successful formation and total fallback outage",async()=>{
  const fallback=(fail)=>[0,1,2,3].map(i=>({model:{id:String(i),name:String(i),providerID:"fixture"},
    async complete(messages){
      if(JSON.parse(messages[1].content).phase!=="formation"&&fail)throw Error("offline")
      return "PASS"
    }
  }))
  for(const [fail,coverage,reason] of [[true,"failed","failed"],[false,"complete","no_eligible"]]){
    const result=await runBreakingTeams(fallback(fail),"test")
    assert.deepEqual([result.effectiveMode,result.coverage,result.stopReason,result.recommendation],["debate",coverage,reason,null])
  }
})

test("FR06: two or three members cannot be divided, so they debate at once instead of paying for a vote on it",async()=>{
  for(const n of [2,3]){
    const phases=[]
    const r=await runBreakingTeams(["A","B","C"].slice(0,n).map(id=>({model:{id,name:id,providerID:"fixture"},async complete(messages){
      const {phase,round}=JSON.parse(messages[1].content)
      phases.push(phase)
      return round===1?"PROPOSE:plan "+id:id==="A"?"LEAD:ok":"SUPPORT:A:ok"
    }})),"fixture")
    assert.deepEqual([r.effectiveMode,r.fallbackReason,r.decision,r.coverage,r.formationBallot],["debate","too_few_members","consensus","complete",null])
    assert.deepEqual(phases,Array(2*n).fill(undefined))
  }
})

test("FR06: global cadence has a separate hard bound, reserves a final eligible vote",async()=>{
  const one=await runBreakingTeams(groupFixture(),"test","",4,2,3,1,undefined,undefined,undefined,1)
  assert.deepEqual([one.globalRounds,one.rounds],[1,2])
  const args=[groupFixture(),"test","",4,2,3,1,undefined,undefined,undefined]
  for(const bad of [0,1.5,5,NaN])await assert.rejects(runBreakingTeams(...args,bad),/global round bound/)
  args[6]=0
  await assert.rejects(runBreakingTeams(...args),/global round interval/)
})

test("FR06: a broadcast after local approval reopens recipients and requires a fresh scoped approval",async()=>{
  const run=async(limit)=>{
    const captures=[]
    const actors=["A","B","C","D"].map((id,i)=>({model:{id,name:id,providerID:"fixture"}, async complete(messages){
      const x=JSON.parse(messages[1].content),lead=i<2?"A":"C"
      captures.push(x)
      if(x.phase==="formation")return wire(split(i<2?"x":"y"))
      if(x.phase==="local"&&x.round===1)return wire({type:"PROPOSE",text:"Plan "+id})
      if(x.phase==="local")return wire({type:id===lead?"LEAD":"SUPPORT",proposalId:lead+":1:1",reason:"checked snapshot"})
      if(x.globalRound===1)return "PASS"
      if(x.globalRound===2&&id==="A")return wire({type:"BROADCAST",message:"Consider backward compatibility"})
      return wire({type:"PASS",synthesisId:x.synthesis.id,approved:true})
    }}))
    return {r:await runBreakingTeams(actors,"test","",limit,2,2,1,undefined,undefined,undefined,3),captures}
  }
  const issue="broadcast:2:A"
  const {r,captures}=await run(3)
  const receiver=r.subTeams.find(t=>t.name==="y")
  assert.equal(r.converged,true)
  assert.equal(receiver.rounds,3)
  assert.deepEqual(receiver.deliveredBroadcastIds,[issue])
  assert.deepEqual(receiver.reviewedBroadcastIds,[issue])
  assert.deepEqual(receiver.pendingBroadcastIds,[])
  assert.ok(captures.filter(x=>x.phase==="local"&&x.teamId===receiver.id&&x.round===3).every(x=>x.messages[0].id===issue))
  assert.deepEqual(r.globalBallots.at(-1).votes.map(v=>v.teamId),["team-1","team-2"])
  const ended=(await run(2)).r
  assert.equal(ended.converged,false)
  assert.equal(ended.coverage,"partial")
  assert.deepEqual(ended.uncoveredTeams,[receiver.id])
  const blocked=ended.subTeams.find(t=>t.id===receiver.id)
  assert.equal(blocked.status,"blocked")
  assert.deepEqual(blocked.crossTeamMessages.map(m=>m.id),[issue])
  assert.deepEqual(blocked.pendingBroadcastIds,[issue])
  assert.deepEqual(blocked.deliveredBroadcastIds,[])
  assert.deepEqual(blocked.reviewedBroadcastIds,[])
  assert.notEqual(ended.recommendation?.participantId,"C")
  assert.match(ended.recommendation.rationale,/Open objections: A: Consider backward compatibility/)
})

test("FR06: every member votes on the synthesis; one voice neither certifies nor vetoes a team",async()=>{
  const run=async(global,n=6)=>{
    const seen=[], ids=["A","B","C","D","E","F"].slice(0,n)
    const r=await runBreakingTeams(ids.map((id,i)=>({model:{id,name:id,providerID:"fixture"}, async complete(messages){
      const x=JSON.parse(messages[1].content),half=n/2,lead=i<half?"A":ids[half]
      if(x.phase==="formation")return wire({type:"SPLIT",teams:[{team:"x",focus:"X",members:ids.slice(0,half)},{team:"y",focus:"Y",members:ids.slice(half)}]})
      if(x.phase==="local"&&x.round===1)return wire({type:"PROPOSE",text:"Plan "+id})
      if(x.phase==="local")return wire({type:id===lead?"LEAD":"SUPPORT",proposalId:lead+":1:1",reason:"checked"})
      seen.push([id,x.globalRound,x.synthesis.id,x.quorum])
      return x.globalRound===1?wire({type:"PASS"}):wire(global(id,x))
    }})),"fixture")
    return {r,seen}
  }
  const yes=x=>({type:"PASS",synthesisId:x.synthesis.id,approved:true})
  const all=await run((_,x)=>yes(x))
  assert.equal(all.r.decision,"consensus")
  const shown=all.seen.filter(s=>s[1]===2)
  assert.deepEqual([shown.map(s=>s[0]).sort().join(""),new Set(shown.map(s=>s[2])).size,shown[0][3]],["ABCDEF",1,2])
  assert.equal(shown[0][2],all.r.recommendation.proposalId)
  // The author of each plan is not enough, and neither is the rest of the team without its author.
  const alone=(await run((id,x)=>"AD".includes(id)?yes(x):{type:"PASS"})).r
  assert.deepEqual([alone.decision,alone.globalBallots.at(-1).votes.length],["best_effort",0])
  const without=(await run((id,x)=>id==="D"?{type:"PASS"}:yes(x))).r
  assert.deepEqual([without.decision,without.uncoveredTeams],["best_effort",["team-2"]])
  // An outvoted member does not block the result, but the caller sees the objection.
  for(const objection of [{type:"BROADCAST",message:"Rollback is missing"},{type:"PASS",approved:false,reason:"Rollback is missing"}]) {
    const {r}=await run((id,x)=>id!=="B"?yes(x):objection.type==="PASS"?{...objection,synthesisId:x.synthesis.id}:objection)
    assert.deepEqual([r.decision,r.globalBallots.at(-1).votes.map(v=>v.approvedBy)],["consensus",[["A","C"],["D","E","F"]]])
    assert.match(r.recommendation.rationale,/Open objections: B: Rollback is missing/)
    const {actorId,phase,round,kind,text,teamId}=r.considerations.at(-1)
    assert.deepEqual([actorId,phase,round,kind,text,teamId],["B","global",2,objection.type==="PASS"?"CHALLENGE":"BROADCAST","Rollback is missing","team-1"])
  }
  // In a team of two, both must agree.
  const pair=(await run((id,x)=>id==="B"?{type:"BROADCAST",message:"Rollback is missing"}:yes(x),4)).r
  assert.deepEqual([pair.decision,pair.globalBallots.at(-1).votes.map(v=>v.teamId)],["best_effort",["team-2"]])
})
