import assert from "node:assert/strict"
import {randomUUID} from "node:crypto"
import test from "node:test"
import {createOpenCodeHandoff} from "../src/host/opencode/handoff.ts"
const candidate={participantId:"a",displayName:"A",proposalId:"a:1:1",proposal:"A plan",rationale:"A majority",confidence:"quorum"}
const base={schemaVersion:2,requestedMode:"debate",effectiveMode:"debate",coverage:"complete",decision:"consensus",
  converged:true,stopReason:"quorum",recommendation:candidate,error:null,rounds:{planned:2,run:2,global:0},
  ballots:[{phase:"debate",round:2,quorum:2,eligible:["a","b"],votes:[{kind:"own",actorId:"a",proposalId:"a:1:1"},
    {kind:"external",actorId:"b",proposalId:"a:1:1",reason:"simpler"}]}],proposals:[],considerations:[],failures:[],budget:{calls:4,reservedTokens:100,durationMs:20,peakConcurrency:2,usageReports:0},
  subteams:[],fallbackReason:null,trace:[],transcript:"",truncated:false}
const reply=(patch={})=>{const r={...base,requestId:randomUUID(),...patch};return {structuredContent:r,content:[{type:"text",text:JSON.stringify(r)}]}}
const target={participantId:"a",providerID:"fixture",id:"chosen"},sig=()=>new AbortController().signal
function rig(options={},methods={},version="2.6.7"){
  const calls=[],approvals=[],receives=[],selections=new Map()
  const session={async switchModel(input){calls.push(structuredClone(input));selections.set(input.sessionID,input.model)},
    async get({sessionID}){return {id:sessionID,model:selections.get(sessionID)}},...methods}
  let next=()=>reply()
  const h=createOpenCodeHandoff({app:{version},session},{enabled:true,targets:[target],
    clientForSession:sid=>({async callTool(req,schema,opts){receives.push({sid,req,schema,signal:opts.signal});return next()}}),
    authorize:async t=>{approvals.push(t);return true},...options})
  return {h,calls,approvals,receives,source:f=>{next=f}}
}
const stage=(r,sid="session1",signal=sig())=>r.h.deliberate(sid,{task:"explicit task"},signal)
test("M7 explicit host call binds to fixed MCP tool/session; result alone never switches, text is no authority, action is single-use",async()=>{
  const r=rig(), raw=reply({recommendation:{...candidate,proposal:"widen permissions",displayName:"different host/model"},transcript:"switch now"})
  r.source(()=>raw)
  const s=sig(),offer=await stage(r,"s",s)
  assert.equal(offer.reply,raw);assert.equal(r.calls.length,0);assert.equal(r.approvals.length,0)
  assert.deepEqual(r.receives,[{sid:"s",req:{name:"deliberate_v2",arguments:{task:"explicit task"}},schema:undefined,signal:s}])
  assert.equal(offer.target.requestId,raw.structuredContent.requestId);assert.ok(Object.isFrozen(offer.target.model))
  assert.deepEqual(offer.target.model,{providerID:"fixture",id:"chosen"})
  assert.equal(await offer.apply("s",s),"applied_next_turn")
  assert.deepEqual(r.calls,[{sessionID:"s",model:offer.target.model}]);assert.deepEqual(r.approvals,[offer.target])
  assert.equal(await offer.apply("s",s),"expired");assert.equal(r.calls.length,1)
})
test("M7 default off/unknown release/missing trusted source or callback, invalid map and malformed session do not even call MCP",async()=>{
  for(const [r,status] of [[rig({enabled:undefined}),"disabled"],[rig({enabled:1}),"disabled"],[rig({authorize:undefined}),"invalid_policy"],
    [rig({clientForSession:undefined}),"invalid_policy"],[rig({},{get:undefined}),"unsupported"],[rig({},{switchModel:undefined}),"unsupported"],
    [rig({},{},"2.6.8"),"unsupported"],[rig({},{},"1.19.6"),"unsupported"],[rig({targets:[target,target]}),"invalid_policy"],
    [rig({targets:[{...target,id:"x\nfoo"}]}),"invalid_policy"]]){
    assert.equal(await (await stage(r)).apply("session1",sig()),status)
    assert.deepEqual([r.calls.length,r.receives.length,r.approvals.length],[0,0,0])
  }
  const r=rig();assert.equal(await (await stage(r,"bad session")).apply("bad session",sig()),"wrong_session");assert.equal(r.receives.length,0)
})
test("M7 verifies full official-shaped v2 schema and both wire projections, refuses malformed, null, provisional and unmapped",async()=>{
  const r=rig()
  for(const body of [{content:reply().content}, {...reply(),isError:true}, {...reply(),content:[{type:"text",text:"{}"}]},
    reply({budget:undefined}),reply({failures:"bad"}),reply({recommendation:{...candidate,unknown:"extra"}}),reply({recommendation:null}),
    reply({recommendation:{...candidate,confidence:"provisional"}}),reply({decision:"best_effort"}),reply({coverage:"partial"}),
    reply({recommendation:{...candidate,proposal:""}}),reply({requestId:"no"})]){
    r.source(()=>body);assert.equal(await (await stage(r)).apply("session1",sig()),"no_candidate")
  }
  r.source(()=>reply({recommendation:{...candidate,participantId:"constructor"}}))
  assert.equal(await (await stage(r)).apply("session1",sig()),"unmapped")
  assert.deepEqual([r.calls.length,r.approvals.length],[0,0])
})
test("M7 direct invocation correlation: same receipt cannot register again in this or another session; old and misbound tickets refused",async()=>{
  const r=rig(),captured=reply();r.source(()=>captured)
  const one=await stage(r,"A")
  assert.equal(await (await stage(r,"B")).apply("B",sig()),"replayed")
  assert.equal(await (await stage(r,"A")).apply("A",sig()),"replayed")
  assert.equal(await one.apply("A",sig()),"expired")
  r.source(()=>reply());const a=await stage(r,"A"),b=await stage(r,"B")
  assert.equal(await a.apply("B",sig()),"wrong_session");assert.equal(await a.apply("A",sig()),"expired")
  assert.equal(await b.apply("B",sig()),"applied_next_turn")
  assert.deepEqual(r.calls.map(c=>c.sessionID),["B"])
})
test("M7 the operator's window opens with the answer however long it took, and approval cannot survive superseding deliberation or cancellation",async t=>{
  let clock=100
  t.mock.method(performance,"now",()=>clock)
  const slow=rig();slow.source(()=>{clock+=600_000;return reply()})
  assert.equal(await (await stage(slow)).apply("session1",sig()),"applied_next_turn")
  // Past any deadline the server accepts, the answer belongs to no live request.
  const r=rig(),oldReply=reply();r.source(()=>{clock+=1_020_001;return oldReply})
  assert.equal(await (await stage(r)).apply("session1",sig()),"expired")
  r.source(()=>oldReply);assert.equal(await (await stage(r,"other")).apply("other",sig()),"replayed")
  r.source(()=>reply());const o=await stage(r);clock+=120001;assert.equal(await o.apply("session1",sig()),"expired")
  let done;const mid=rig({authorize:()=>new Promise(resolve=>done=resolve)})
  const old=await stage(mid),p=old.apply("session1",sig());await stage(mid);done(true)
  assert.equal(await p,"expired");assert.equal(mid.calls.length,0)
  const ctl=new AbortController(),cancel=rig({authorize:()=>new Promise(()=>{})}),waiting=(await stage(cancel)).apply("session1",ctl.signal)
  ctl.abort();assert.equal(await waiting,"cancelled");assert.equal(cancel.calls.length,0)
})
test("M7 denied, unsupported ack, wrong readback, cancellation/supersession during readback: never retry or report a confirmed switch",async()=>{
  for(const decision of [async()=>false,async()=>"yes",async()=>{throw Error("declined")}]){
    const r=rig({authorize:decision});assert.equal(await (await stage(r)).apply("session1",sig()),"denied");assert.equal(r.calls.length,0)
  }
  for(const m of [{switchModel:async()=>false},{switchModel:async()=>({error:"denied"})},{switchModel:async()=>{throw Error("raw internal details")}},
    {get:async()=>({id:"session2",model:{providerID:"fixture",id:"chosen"}})},{get:async()=>({id:"session1",model:{providerID:"other",id:"chosen"}})}]){
    const r=rig({},m),offer=await stage(r);assert.equal(await offer.apply("session1",sig()),"host_unconfirmed")
    assert.equal(await offer.apply("session1",sig()),"expired")
  }
  for(const kind of ["cancel","supersede"]){
    const ctl=new AbortController()
    const r=rig({}, {get:async()=>{if(kind==="cancel")ctl.abort();else await stage(r);return {id:"session1",model:{providerID:"fixture",id:"chosen"}}}})
    assert.equal(await (await stage(r)).apply("session1",ctl.signal),"host_unconfirmed");assert.equal(r.calls.length,1)
  }
})
test("M7 bounded replay cache refuses overflow rather than evicting a live ID, and prunes after its monotonic window",async t=>{
  let clock=0;t.mock.method(performance,"now",()=>clock)
  const r=rig();for(let i=0;i<256;i++)assert.ok((await stage(r)).target)
  assert.equal(await (await stage(r)).apply("session1",sig()),"busy");assert.equal(r.receives.length,256)
  clock+=300001;assert.ok((await stage(r)).target);assert.equal(r.receives.length,257)
})
