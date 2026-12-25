import assert from "node:assert/strict"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { randomUUID } from "node:crypto"
import { runDebate } from "../src/debate.ts"
import { MAX_V2_REPLY_BYTES, projectV2, resultSchema, traceCollector } from "../src/transport/result-v2.ts"
import { fixture, within, LEGACY, V2 } from "./fixtures/v2-stdio.mjs"

const fields = ["schemaVersion","requestId","requestedMode","effectiveMode","coverage","decision","stopReason",
  "converged","recommendation","rounds","ballots","proposals","considerations","failures","budget","subteams","trace","transcript","truncated","error","fallbackReason"]
const strictKeys = (value, keys) => assert.deepEqual(Object.keys(value).sort(), [...keys].sort())
const tuple = r => [r.coverage,r.decision,r.stopReason,r.converged]
function wire(f, reply, isError=false) {
  assert.equal(reply.isError===true,isError)
  assert.equal(reply.content.length,1); assert.equal(reply.content[0].type,"text")
  const r = reply.structuredContent
  assert.ok(r)
  strictKeys(r,fields)
  // A text-only client sees the *same* value, as exactly one JSON serialization.
  assert.deepEqual(JSON.parse(reply.content[0].text),r)
  assert.equal(reply.content[0].text,JSON.stringify(r))
  const check=f.validate(r)
  assert.ok(check.valid,check.errorMessage)
  assert.equal(r.schemaVersion,2)
  assert.equal(typeof r.requestId,"string"); assert.ok(r.requestId.length>0)
  assert.equal(r.converged,r.decision==="consensus")
  assert.equal(r.recommendation===null,r.decision==="none")
  assert.equal(typeof r.truncated,"boolean")
  assert.ok(Buffer.byteLength(r.transcript)<=24000)
  assert.ok(Buffer.byteLength(JSON.stringify(reply))<=256*1024)
  strictKeys(r.rounds,["planned","run","global"])
  for(const k of ["calls","reservedTokens","durationMs"]) assert.ok(Number.isFinite(r.budget[k])&&r.budget[k]>=0,k)
  if(isError) { assert.ok(r.error);strictKeys(r.error,["code","message"]) }
  else assert.equal(r.error,null)
  return r
}

test("M5 strict stdio: advertised output schema, checked recommendation/ballot/usage and exact text projection from one run",async t=>{
  const f=await fixture(t)
  assert.deepEqual(f.tools.map(x=>x.name).sort(),[LEGACY,V2])
  const v1=f.tools.find(x=>x.name===LEGACY),v2=f.tools.find(x=>x.name===V2)
  assert.equal(v1.outputSchema,undefined)
  assert.deepEqual(v1.inputSchema,v2.inputSchema)
  assert.equal(v2.outputSchema.type,"object")
  assert.deepEqual(v2.outputSchema.required.toSorted(),fields.toSorted())

  const r=wire(f,await f.call(V2,"consensus"))
  assert.deepEqual(tuple(r),["complete","consensus","quorum",true])
  assert.deepEqual([r.requestedMode,r.effectiveMode,r.fallbackReason],["debate","debate",null])
  assert.deepEqual(r.rounds,{planned:2,run:2,global:0})
  assert.deepEqual(r.failures,[]);assert.deepEqual(r.subteams,[])
  strictKeys(r.recommendation,["displayName","participantId","proposalId","proposal","rationale","confidence"])
  assert.deepEqual([r.recommendation.participantId,r.recommendation.displayName,r.recommendation.proposal,r.recommendation.confidence],
    ["p0","Alpha","retain the verified plan","quorum"])
  assert.ok(r.recommendation.rationale.length>0)
  assert.equal(r.trace[0].type,"request_started");assert.equal(r.trace.at(-1).type,"request_finished")
  assert.equal(r.trace.filter(e=>e.type==="provider_started").length,4)
  assert.ok(r.trace.every(e=>typeof e.type==="string"&&e.offsetMs>=0))
  assert.doesNotMatch(JSON.stringify(r.trace),/retain the verified plan/)
  const ballot=r.ballots.find(b=>b.phase==="debate"&&b.round===2)
  assert.deepEqual(ballot.eligible,["p0","p1"]);assert.equal(ballot.quorum,2)
  assert.deepEqual(ballot.votes.map(v=>[v.actorId,v.proposalId,v.kind]).sort(),
    [["p0",r.recommendation.proposalId,"own"],["p1",r.recommendation.proposalId,"external"]])
  assert.equal(f.requests.length,4);assert.equal(r.budget.calls,f.requests.length)
  assert.equal(r.budget.reservedTokens,4*8192);assert.equal(r.budget.observedTokens,32)
  assert.match(r.transcript,/retain the verified plan/)
  for(const mutate of [o=>{delete o.schemaVersion},o=>o.schemaVersion=1,o=>o.coverage="undocumented",o=>o.unknown=true,
    o=>o.rounds.run="2",o=>o.budget.calls=-1,o=>o.recommendation.displayName=12,o=>o.recommendation.extra="unpublished",
    o=>o.ballots[0].votes[0].kind="mystery",o=>o.ballots[0].quorum=-1]) {
    const mutated=structuredClone(r);mutate(mutated)
    assert.equal(f.validate(mutated).valid,false,"advertised schema accepted an invalid object")
  }
})

test("M5 stdio: valid all-PASS, partial best effort and total provider failure remain distinguishable by strict and text consumers",async t=>{
  const f=await fixture(t)
  const pass=wire(f,await f.call(V2,"pass"))
  assert.deepEqual(tuple(pass),["complete","none","no_eligible",false])
  assert.equal(pass.recommendation,null);assert.deepEqual(pass.failures,[])
  assert.ok(pass.ballots.every(b=>b.votes.length===0))
  const best=wire(f,await f.call(V2,"partial-best"))
  assert.deepEqual(tuple(best),["partial","best_effort","round_limit",false])
  assert.equal(best.recommendation.participantId,"p0");assert.equal(best.recommendation.confidence,"provisional")
  assert.equal(best.failures.length,2)
  assert.ok(best.failures.every(e=>e.participantId==="p1" && e.phase==="debate" && e.code==="PROVIDER_UNAVAILABLE" && e.status===503))
  const failed=wire(f,await f.call(V2,"outage"),true)
  assert.deepEqual(tuple(failed),["failed","none","failed",false])
  assert.equal(failed.recommendation,null);assert.equal(failed.error.code,"PROVIDERS_FAILED")
  assert.equal(failed.error.message,"No participant could complete the deliberation. p0, p1: PROVIDER_UNAVAILABLE (HTTP 503), the provider is temporarily unavailable.")
  assert.equal(JSON.parse((await f.call(LEGACY,"outage")).content[0].text).message,failed.error.message)
  assert.equal(failed.budget.calls,4);assert.equal(failed.failures.length,4)
  assert.equal(new Set([pass.requestId,best.requestId,failed.requestId]).size,3)
  assert.equal(f.requests.length,16)
  assert.doesNotMatch(JSON.stringify(failed)+f.stderr(),/synthetic-private-provider-diagnostic/)
})

test("M5 stdio: completed HTTP responses without usable signals fail; an actual abstention is not a parse failure",async t=>{
  const f=await fixture(t)
  const invalid=wire(f,await f.call(V2,"invalid-signals"),true)
  assert.deepEqual(tuple(invalid),["failed","none","failed",false])
  assert.equal(invalid.error.code,"INVALID_SIGNAL")
  assert.equal(invalid.recommendation,null);assert.equal(invalid.failures.length,4)
  assert.ok(invalid.failures.every(x=>x.code==="INVALID_SIGNAL"&&x.phase==="debate"))
  assert.ok(invalid.ballots.every(b=>b.votes.length===0))
  const mixed=wire(f,await f.call(V2,"mixed-signals"))
  assert.deepEqual(tuple(mixed),["partial","none","no_eligible",false])
  assert.equal(mixed.recommendation,null);assert.equal(mixed.failures.length,2)
  assert.ok(mixed.failures.every(x=>x.participantId==="p1"&&x.code==="INVALID_SIGNAL"))
  assert.ok(mixed.ballots.every(b=>b.votes.length===0))
  assert.equal(f.requests.length,8)
})

test("M5 stdio: fixed electorate permits genuine partial coverage consensus and never shrinks eligibility",async t=>{
  const f=await fixture(t,{n:3})
  const r=wire(f,await f.call(V2,"partial-quorum"))
  assert.deepEqual(tuple(r),["partial","consensus","quorum",true])
  const last=r.ballots.at(-1)
  assert.deepEqual(last.eligible,["p0","p1","p2"])
  assert.equal(last.quorum,2)
  assert.deepEqual(last.votes.map(v=>v.actorId).sort(),["p0","p1"])
  assert.ok(r.failures.every(e=>e.participantId==="p2"))
  assert.equal(r.budget.calls,6)
  // One remaining dispatch in round two: an eligible plan survives, but the fixed
  // electorate did not approve it. Exhaustion alone must not erase a useful result.
  await f.setPolicy({maxCalls:4})
  const limited=wire(f,await f.call(V2,"consensus"))
  assert.deepEqual(tuple(limited),["partial","best_effort","budget_exhausted",false])
  assert.equal(limited.recommendation.participantId,"p0");assert.equal(limited.recommendation.confidence,"provisional")
  assert.equal(limited.budget.calls,4)
  assert.ok(limited.failures.some(e=>e.code==="BUDGET_EXHAUSTED"))
})

test("M5 stdio: split formation/local/global ratification preserve team scope; an explicit flat fallback stays distinguishable",async t=>{
  const f=await fixture(t,{n:4})
  const r=wire(f,await f.call(V2,"teams",{mode:"subteams"}))
  assert.deepEqual([r.requestedMode,r.effectiveMode,r.coverage,r.decision],["subteams","subteams","complete","consensus"])
  assert.deepEqual(r.subteams.map(x=>x.memberIds.toSorted()).sort(),[["p0","p1"],["p2","p3"]])
  assert.ok(r.subteams.every(x=>x.status==="done"))
  const formation=r.ballots.find(b=>b.phase==="formation")
  assert.deepEqual(formation.eligible,["p0","p1","p2","p3"])
  assert.equal(formation.quorum,3)
  assert.deepEqual(formation.votes.map(v=>[v.actorId,v.kind]).sort(),[["p0","split"],["p1","split"],["p2","split"]])
  const last=r.ballots.find(b=>b.phase==="global"&&b.round===r.rounds.global)
  assert.deepEqual(last.eligible.toSorted(),r.subteams.map(team=>team.id).sort())
  assert.equal(last.quorum,2)
  assert.equal(last.synthesisId,r.recommendation.proposalId)
  assert.deepEqual(last.votes.map(v=>v.teamId).toSorted(),last.eligible.toSorted())
  assert.ok(last.votes.every(v=>v.kind==="team"&&v.synthesisId===last.synthesisId))
  assert.deepEqual(last.votes.map(v=>v.approvedBy),[["p0","p1"],["p2","p3"]])
  assert.deepEqual(r.proposals.map(p=>[p.teamId,p.proposalId,p.text]),[["team-1","p0:1:1","logic plan"],["team-1","p1:1:1","case"],
    ["team-2","p2:1:1","docs plan"],["team-2","p3:1:1","note"]])
  assert.ok(r.ballots.filter(b=>b.phase==="local").every(b=>r.subteams.some(t=>t.id===b.teamId)))

  const flat=wire(f,await f.call(V2,"fallback",{mode:"subteams"}))
  assert.deepEqual([flat.requestedMode,flat.effectiveMode,flat.fallbackReason,flat.decision],["subteams","debate","no_split_majority","consensus"])
  assert.deepEqual(flat.subteams,[]);assert.equal(flat.rounds.global,0)
  assert.match(flat.transcript,/FALLBACK/)
  assert.equal(flat.budget.calls,f.requests.filter(q=>q.task==="fallback").length)
})

test("M5 stdio: v2 error envelopes for request deadline and zero-call credit exhaustion; no ghost sockets or free retries",async t=>{
  const f=await fixture(t,{policy:{deadlineMs:1000,providerTimeoutMs:5000}}), h=f.armHold()
  const pending=f.call(V2,"hold")
  await within(h.started,"provider requests started")
  const deadline=wire(f,await pending,true)
  assert.equal(deadline.stopReason,"deadline");assert.equal(deadline.error.code,"DEADLINE")
  assert.equal(deadline.recommendation,null);assert.equal(deadline.budget.calls,2)
  await within(h.ended,"provider sockets close after deadline")
  await f.setPolicy({reservedTokens:1})
  const empty=wire(f,await f.call(V2,"consensus"),true)
  assert.equal(empty.stopReason,"budget_exhausted");assert.equal(empty.error.code,"BUDGET_EXHAUSTED")
  assert.equal(empty.budget.calls,0);assert.equal(empty.budget.reservedTokens,0)
  assert.equal(empty.recommendation,null)
  assert.equal(f.requests.length,2)
})

test("FR05 stdio: a deadline after a finished round returns the provisional plan through both tools; progress is opt-in",async t=>{
  const f=await fixture(t,{policy:{deadlineMs:1500,providerTimeoutMs:5000}}),seen=[]
  const r=wire(f,await f.call(V2,"stall-late",{},{onprogress:p=>seen.push(p)}))
  assert.deepEqual(tuple(r),["partial","best_effort","deadline",false])
  assert.deepEqual([r.recommendation.proposal,r.recommendation.confidence],["retain the verified plan","provisional"])
  assert.deepEqual(seen,[{progress:1,message:"debate round 1 finished"},{progress:2,message:"debate round 2 finished"}])
  const old=await f.call(LEGACY,"stall-late")
  assert.notEqual(old.isError,true)
  const text=JSON.parse(old.content[0].text)
  assert.deepEqual([text.recommended,text.converged],["Alpha",false])
})

test("M5 stdio: request validation and bad config still give a typed, redacted result without starting a model",async t=>{
  const f=await fixture(t)
  for(const args of [{mode:"debate"},{task:"fixture",mode:"unsupported"}]){
    const packet=await f.rawCall(V2,args)
    assert.equal(packet.jsonrpc,"2.0")
    assert.equal(packet.error,undefined)
    assert.equal(packet.result.isError,true)
    assert.equal(packet.result.structuredContent,undefined)
    assert.match(packet.result.content[0].text,/Input validation error/)
  }
  assert.equal(f.requests.length,0,"SDK rejected malformed calls before the app or providers ran")
  const huge=wire(f,await f.call(V2,"語".repeat(7500),{context:"文".repeat(4000)}),true)
  assert.equal(huge.error.code,"INVALID_INPUT")
  await f.setPolicy({parallel:9})
  const bad=wire(f,await f.call(V2,"private-input-marker",{mode:"subteams"}),true)
  assert.equal(bad.error.code,"INVALID_CONFIG")
  assert.equal(bad.error.message,"The Conclave configuration is not valid: policy.parallel is above the maximum of 8.")
  for(const r of [huge,bad]){
    assert.equal(r.budget.calls,0);assert.equal(r.effectiveMode,null);assert.equal(r.recommendation,null)
    assert.equal(r.stopReason,"failed")
    assert.doesNotMatch(JSON.stringify(r),/private-input-marker|config\.json|語|文/)
  }
  assert.notEqual(huge.requestId,bad.requestId);assert.equal(f.requests.length,0)
})

test("M5 stdio: both tool names share one busy slot; real SDK cancellation closes each held call and allows recovery",async t=>{
  const f=await fixture(t)
  for(const [running,second] of [[V2,LEGACY],[LEGACY,V2]]){
    const h=f.armHold(),abort=new AbortController()
    const active=f.call(running,"hold",{}, {signal:abort.signal})
    await within(h.started,"two held calls")
    const busy=await f.call(second,"never dispatched")
    if(second===V2){
      const r=wire(f,busy,true)
      assert.equal(r.error.code,"BUSY");assert.equal(r.budget.calls,0);assert.equal(r.recommendation,null)
    }else{
      assert.equal(busy.isError,true);assert.equal(busy.structuredContent,undefined)
      assert.equal(JSON.parse(busy.content[0].text).code,"BUSY")
    }
    abort.abort(new Error("synthetic-private-cancel-marker"))
    await assert.rejects(active);await within(h.ended,"provider sockets close after SDK cancel")
    // The peers can observe their socket close just before the server drains its scope.
    let success
    for(let i=0;i<30;i++){
      const r=await f.call(V2,"consensus")
      if(!r.isError){success=wire(f,r);break}
      assert.equal(wire(f,r,true).error.code,"BUSY");await delay(15)
    }
    assert.equal(success?.decision,"consensus")
  }
  assert.equal(f.requests.filter(x=>x.task==="hold").length,4)
  assert.equal(f.requests.filter(x=>x.task==="consensus").length,8)
  assert.equal(f.requests.filter(x=>x.task==="never dispatched").length,0)
  assert.doesNotMatch(f.stderr(),/synthetic-private-cancel-marker/)
})

test("M5 stdio: bounded dual representation advertises transcript truncation without dropping winning evidence",async t=>{
  const f=await fixture(t)
  const r=wire(f,await f.call(V2,"padded"))
  assert.equal(r.truncated,true)
  assert.equal(r.recommendation.participantId,"p0")
  assert.equal(r.recommendation.proposal,"retain the verified plan")
  assert.equal(r.ballots.at(-1).votes.length,2)
  assert.equal(r.budget.calls,4)
})

test("FR09: an oversized answer sheds copies and history first; the plan, its votes and every objection survive",async()=>{
  const wide=n=>"\u6f22".repeat(n), line=o=>"CONCLAVE_SIGNAL "+JSON.stringify(o)
  const r=await runDebate(Array.from({length:8},(_,i)=>({model:{id:"p"+i,name:"M"+i,providerID:"fixture"},async complete(messages){
    const {round}=JSON.parse(messages[1].content)
    if(round<4&&(i>0||round===1))return line({type:"PROPOSE",text:wide(4000)})
    return i===7?line({type:"CHALLENGE",proposalId:"p0:1:1",reason:"no rollback "+wide(900)}):line({type:i?"SUPPORT":"LEAD",proposalId:"p0:1:1",reason:wide(1000)})
  }})),"fixture","",4)
  const reply=projectV2({requested:"debate",requestId:randomUUID(),startedAt:performance.now(),planned:4,log:traceCollector()},r), v=reply.structuredContent
  assert.ok(Buffer.byteLength(JSON.stringify(reply))<=MAX_V2_REPLY_BYTES)
  assert.ok(resultSchema.safeParse(v).success)
  assert.deepEqual([v.decision,v.truncated,v.recommendation.proposal.length],["consensus",true,4000])
  assert.equal(v.ballots.at(-1).votes.length,7)
  assert.match(v.considerations.at(-1).text,/^no rollback/)
  assert.ok(v.proposals.every(p=>p.text.length<=600&&p.text.endsWith("\u2026")))
})
