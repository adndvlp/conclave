import test from "node:test"
import assert from "node:assert/strict"
import { readBallot, resolveRound } from "../src/domain/ballot.ts"
import { runBreakingTeams, runDebate } from "../src/debate.ts"
import { members } from "./fixtures/ballots.mjs"

const line = obj => "CONCLAVE_SIGNAL " + JSON.stringify(obj)
const roster = [{id:"a",name:"GPT"}, {id:"b",name:"GPT Pro"}, {id:"c",name:"Reviewer"}]
const visible = roster.slice(0,2).map(({id})=>({id:id+":1:1",actorId:id,round:1,text:"plan "+id}))
const support = {type:"SUPPORT",proposalId:"b:1:1",reason:"tested"}
test("FR03: canonical final line is bounded, phase-aware, unique and snapshot-scoped", () => {
  assert.deepEqual(readBallot("analysis\n"+line(support),2,"c",roster,visible),support)
  for (const input of [line({...support,extra:true}), line({...support,reason:""}), line({...support,reason:"x".repeat(1001)}),
    line(support)+"\nPASS", line({...support,proposalId:"b:2:1"}), line(support)+"\ntrailing commentary",
    line({...support,type:"LEAD"}), "CONCLAVE_SIGNAL {", "SUPPORT:GP:ambiguous"]) {
    assert.equal(readBallot(input,2,"c",roster,visible),null,input)
  }
  assert.equal(readBallot(line(support),2,"b",roster,visible),null)
  assert.equal(readBallot(line(support),1,"c",roster,visible),null)
  assert.deepEqual(readBallot("SUPPORT:GPT Pro:tested",2,"c",roster,visible),support)
  assert.equal(readBallot("SUPPORT:GPT Pro:tested",2,"c",roster,[...visible,{...visible[1],id:"b:2:1"}]),null)
})

test("FR04: canonical proposal quorum, evidence and host/user snapshots", async () => {
  const team = members([["GPT",line({type:"PROPOSE",text:"first"}),"PASS"],
    ["GPT Pro",line({type:"PROPOSE",text:"second"}),line({type:"LEAD",proposalId:"p1:1:1",reason:"tested"})],
    ["Reviewer","PASS",line({...support,proposalId:"p1:1:1"})]])
  let snapshots = []
  const complete = team[2].complete
  team[2].complete = async messages => {snapshots.push(JSON.parse(messages.at(-1).content).visibleProposals); return complete()}
  const r = await runDebate(team,"fixture")
  assert.deepEqual(snapshots.map(ps=>ps.map(p=>p.id)), [[],["p0:1:1","p1:1:1"]])
  assert.deepEqual([r.decision,r.coverage,r.stopReason,r.recommendation.proposal,r.recommendation.participantId],
    ["consensus","complete","quorum","second","p1"])
  assert.deepEqual(r.ballots.at(-1).votes.map(v=>[v.actorId,v.proposalId,v.kind]),[["p1","p1:1:1","own"],["p2","p1:1:1","external"]])
})

test("FR04: one support cannot accumulate across rounds or lower the fixed electorate", async () => {
  const r=await runDebate(members([["A","PROPOSE:plan","PASS"],["B","PASS","SUPPORT:A:yes"],["Offline",null],["D","PASS"]]),"fixture")
  assert.equal(r.coverage,"partial")
  assert.equal(r.decision,"best_effort")
  assert.equal(r.recommendation.participantId,"p0")
  assert.equal(r.stopReason,"round_limit")
  for (const b of r.ballots.slice(1)) {
    assert.equal(b.quorum,3)
    assert.deepEqual(b.votes.map(v=>v.actorId),["p1"])
  }
})

test("FR04: duplicate submitted actor ballots are not counted; same-round references are invisible", () => {
  const input={actorId:"c",signal:support}
  const r=resolveRound(roster,visible,[{actorId:"b",signal:{...support,type:"LEAD"}},input,input],2,true)
  assert.equal(r.decision,"best_effort")
  assert.deepEqual(r.ballots.votes.map(v=>v.actorId),["b"])
  const later=resolveRound(roster,[],[{actorId:"b",signal:{type:"PROPOSE",text:"plan"}},input],1,false)
  assert.deepEqual(later.ballots.votes.map(v=>v.actorId),["b"])
})

test("FR04: all PASS is complete but indecisive; truncated model output cannot endorse", async () => {
  const p=await runDebate(members([["A","PASS"],["B","PASS"]]),"fixture")
  assert.deepEqual([p.coverage,p.decision,p.recommendation],["complete","none",null])
  const r=await runDebate(members([["A","PROPOSE:plan","LEAD:yes"],["B","PASS","x".repeat(8001)+"\nSUPPORT:A:yes"]]),"fixture")
  assert.equal(r.decision,"best_effort")
  assert.equal(r.coverage,"partial")
  assert.ok(r.failures.some(f=>f.code==="RESPONSE_LIMIT"))
})

test("FR04: a quorum includes the author's own confirmation; an author who abstains, objects or fails leaves the plan provisional", async () => {
  const yes=await runDebate(members([["A","PROPOSE:plan","LEAD:tested"],["B","PASS","SUPPORT:A:yes"],["C","PASS","PASS"]]),"fixture")
  assert.deepEqual([yes.decision,yes.recommendation.confidence],["consensus","quorum"])
  assert.deepEqual(yes.ballots.at(-1).votes.map(v=>v.actorId),["p0","p1"])
  for(const author of ["PASS","CHALLENGE:it loses data"]) {
    const no=await runDebate(members([["A","PROPOSE:plan",author],["B","PASS","SUPPORT:A:yes"],["C","PASS","ALIGN:A:yes"]]),"fixture")
    assert.deepEqual([no.decision,no.stopReason,no.recommendation.proposalId,no.recommendation.confidence],["best_effort","round_limit","p0:1:1","provisional"])
    assert.equal(no.recommendation.rationale.includes("Open objections: A: it loses data"),author!=="PASS")
  }
  const offline=await runDebate(members([["A","PROPOSE:plan",null],["B","PASS","SUPPORT:A:yes"],["C","PASS","ALIGN:A:yes"]]),"fixture")
  assert.equal(offline.coverage,"partial")
  assert.deepEqual([offline.decision,offline.recommendation.proposalId,offline.recommendation.confidence],["best_effort","p0:1:1","provisional"])
})

test("FR04: reasons and objections reach the caller; a plan its own author withdraws ranks last", async () => {
  const r=await runDebate(["p0","p1","p2"].map((id,i)=>({model:{id,name:"M"+i,providerID:"fixture"},async complete(messages){
    const {round}=JSON.parse(messages[1].content)
    if(round===1)return line({type:"PROPOSE",text:"plan "+id})
    if(round===2)return line([{type:"LEAD",proposalId:"p0:1:1",reason:"covers retries"},{type:"SUPPORT",proposalId:"p0:1:1",reason:"smaller change"},
      {type:"CHALLENGE",proposalId:"p0:1:1",reason:"fails on an empty file"}][i])
    throw Error("a quorum ends the debate")
  }})),"fixture")
  assert.equal(r.decision,"consensus")
  assert.equal(r.recommendation.rationale,"2/3 distinct ratifications in round 2; quorum 2.\nIn favour: M0: covers retries | M1: smaller change\nOpen objections: M2: fails on an empty file")
  assert.deepEqual(r.considerations,[{actorId:"p2",round:2,kind:"CHALLENGE",text:"fails on an empty file",proposalId:"p0:1:1"}])
  assert.deepEqual(r.ballots.at(-1).votes.map(v=>v.reason),["covers retries","smaller change"])

  const withdrawn=await runDebate(["p0","p1","p2"].map((id,i)=>({model:{id,name:"M"+i,providerID:"fixture"},async complete(messages){
    const {round}=JSON.parse(messages[1].content)
    if(round===1)return i<2?line({type:"PROPOSE",text:"plan "+id}):"PASS"
    return line([{type:"CHALLENGE",proposalId:"p0:1:1",reason:"it cannot be rolled back"},{type:"SUPPORT",proposalId:"p0:1:1",reason:"simple"},{type:"PASS"}][i])
  }})),"fixture")
  assert.deepEqual([withdrawn.decision,withdrawn.recommendation.proposalId],["best_effort","p1:1:1"])
  // With nothing else to offer it is still shown, and says so.
  const only=await runDebate(members([["A","PROPOSE:plan",line({type:"CHALLENGE",proposalId:"p0:1:1",reason:"wrong"})],["B","PASS"]]),"fixture")
  assert.match(only.recommendation.rationale,/Its own author objects to it\.\nOpen objections: A: wrong/)
  // A reference must name a visible plan.
  assert.equal(readBallot(line({type:"BUILD",proposalId:"p9:1:1",reason:"x"}),2,"p0",[{id:"p0",name:"A"}],[]),null)
})

test("FR05: a failed, empty or weaker later round never erases the best supported plan; a better one replaces it", async () => {
  const plan=a=>line({type:"PROPOSE",text:"plan "+a}), vote=(type,a)=>line({type,proposalId:a+":1:1",reason:"tested"})
  const run=third=>runDebate(["p0","p1","p2","p3"].map((id,i)=>({model:{id,name:"M"+i,providerID:"fixture"},async complete(messages){
    const {round}=JSON.parse(messages[1].content)
    if(round===1)return plan(id)
    // p2 has one outside supporter: provisional, below the quorum of three.
    return round===2 ? id==="p3"?vote("SUPPORT","p2"):vote("LEAD",id) : third(id)
  }})),"fixture")
  for(const third of [()=>{throw Error("offline")},()=>"PASS",()=>"no directive",id=>vote("LEAD",id),
    id=>{if(id!=="p0")throw Error("offline");return vote("SUPPORT","p1")}]) {
    const r=await run(third)
    assert.deepEqual([r.decision,r.stopReason,r.recommendation?.proposalId],["best_effort","round_limit","p2:1:1"])
    assert.match(r.recommendation.rationale,/^2\/4 distinct ratifications in round 2; quorum 3/)
    assert.equal(r.implementer.model.id,"p2")
    assert.equal(r.ballots.length,3)
  }
  const changed=await run(id=>id==="p3"?vote("SUPPORT","p1"):vote("LEAD",id))
  assert.deepEqual([changed.decision,changed.recommendation.proposalId],["best_effort","p1:1:1"])
  const agreed=await run(id=>id==="p0"?vote("LEAD","p0"):vote("SUPPORT","p0"))
  assert.deepEqual([agreed.decision,agreed.recommendation.proposalId],["consensus","p0:1:1"])
})

test("T01 legacy colon aliases and ID/name collisions fail closed; exact canonical ids still work", () => {
  const r=[{id:"p",name:"Short"},{id:"p:long",name:"Long"},{id:"z",name:"Voter"}]
  const ps=r.slice(0,2).map(a=>({id:a.id+":1:1",actorId:a.id,round:1,text:"plan"}))
  assert.equal(readBallot("SUPPORT:p:long:yes",2,"z",r,ps), null)
  assert.equal(readBallot("SUPPORT:p:long:yes",2,"z",r.slice(1),ps.slice(1)).proposalId,"p:long:1:1")
  const clash=[r[0],{id:"other",name:"p"},r[2]]
  assert.equal(readBallot("SUPPORT:p:yes",2,"z",clash,ps),null)
  assert.equal(readBallot(line({type:"SUPPORT",proposalId:"p:long:1:1",reason:"yes"}),2,"z",r,ps).proposalId,"p:long:1:1")
})

test("FR05: exceptions with empty messages still count as provider failures", async () => {
  const p=members([["A","PASS"],["B","PASS"]])
  for(const m of p) m.complete=async()=>{ throw new Error() }
  const r=await runDebate(p,"fixture")
  assert.deepEqual([r.coverage,r.decision,r.stopReason,r.recommendation],["failed","none","failed",null])
  assert.ok(r.failures.every(f=>f.code==="PROVIDER_FAILED"))
})

test("FR05: unusable replies do not count as useful coverage, even after valid formation",async()=>{
  const invalid="This reply has no recognized final signal."
  const flat=await runDebate(members([["A",invalid],["B",invalid]]),"fixture")
  assert.deepEqual([flat.coverage,flat.decision,flat.stopReason,flat.recommendation],["failed","none","failed",null])
  const mixed=await runDebate(members([["A",invalid],["B","PASS"]]),"fixture")
  assert.deepEqual([mixed.coverage,mixed.decision,mixed.stopReason],["partial","none","no_eligible"])
  for(const split of [false,true]) {
    const group=members(["A","B","C","D"].map((name,i)=>[name,data=>data.phase==="formation" ?
      split?(i<2?"BREAK:x:x":"BREAK:y:y"):"PASS":invalid]))
    const result=await runBreakingTeams(group,"fixture")
    assert.deepEqual([result.effectiveMode,result.coverage,result.decision,result.stopReason],
      split?["subteams","partial","none","no_eligible"]:["debate","failed","none","failed"])
    if(split) {
      assert.equal(result.recommendation,null)
      assert.ok(result.subTeams.length>0 && result.subTeams.every(t=>t.status==="blocked"))
    }
  }
})
