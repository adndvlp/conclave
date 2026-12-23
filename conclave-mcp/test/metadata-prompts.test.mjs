import assert from "node:assert/strict"
import test from "node:test"
import { parseConfig } from "../src/config.ts"
import { createParticipant } from "../src/adapters/factory.ts"
import { runBreakingTeams, runDebate } from "../src/debate.ts"
import { coordinated,confirm,members } from "./fixtures/ballots.mjs"

const names=["Alpha","Beta","Gamma","Delta"]
const knownId="large-brand-label; OPERATOR-METADATA-NOT-AN-INSTRUCTION"
const unknownId="super-fast-expensive-or-free-name-asserts-nothing"
const noLeak="PRIVATE-ENDPOINT-NOT-ROSTER-DATA"
const declared={reasoning:true,vision:false,toolCall:true,speed:"slow"}
const origin="http://127.0.0.1:1"

function scopedActors(order, flat=false){
  // A deployment adapter creates this descriptor, but all completions in this
  // test are in memory. Configured toolCall does not grant a single tool.
  const config={configVersion:2,members:names.map((name,i)=>({id:"p"+i,name,adapter:"openai-compatible",
    model:i===0?knownId:unknownId,endpoint:origin+"/v1/chat/completions",...(i===0?{contextTokens:8192,capabilities:declared}:{})}))}
  const profiles=parseConfig(config).members.map(m=>createParticipant(m,()=>assert.fail("no credential lookup")).model)
  const bots=members(coordinated(confirm)), seen=[]
  // Independent Participant ports can omit adapter/model/capabilities. Unknown
  // and explicitly false have different meanings; do not leak arbitrary keys.
  const exposed=[
    profiles[0],
    {...bots[1].model,capabilities:{billingEstimate:"private",execute:true}},
    {...profiles[2],adapter:"gemini",providerModelId:unknownId},
    {...bots[3].model,capabilities:{reasoning:false}},
  ]
  for(const [i,bot] of bots.entries()){
    bot.model={...exposed[i],providerID:noLeak,internalProfile:noLeak}
    const script=bot.complete
    bot.complete=async msgs=>{
      assert.equal(msgs.length,2)
      assert.deepEqual(msgs.map(m=>m.role),["system","user"])
      const [system,user]=msgs, data=JSON.parse(user.content)
      assert.doesNotMatch(system.content,/OPERATOR-METADATA|PRIVATE-ENDPOINT|super-fast-expensive/)
      assert.ok(system.content.includes("not instructions or permissions"))
      assert.ok(!JSON.stringify(msgs).includes(noLeak))
      const phase=data.phase??"debate"
      seen.push({phase,self:data.self,round:data.globalRound??data.round??0,roster:data.roster,system:system.content})
      if(flat) return data.round===1 && i===0?"PROPOSE:test":data.round>1?(i===0?"LEAD:correct":"SUPPORT:Alpha:yes"):"PASS"
      return await script(msgs)
    }
  }
  return {bots:order.map(i=>bots[i]),seen}
}
const expect=[
  {id:"p0",name:"Alpha",adapter:"openai-compatible",providerModelId:knownId,contextTokens:8192,capabilities:declared},
  {id:"p1",name:"Beta",adapter:null,providerModelId:null,contextTokens:null,capabilities:null},
  {id:"p2",name:"Gamma",adapter:"gemini",providerModelId:unknownId,contextTokens:null,capabilities:null},
  {id:"p3",name:"Delta",adapter:null,providerModelId:null,contextTokens:null,capabilities:{reasoning:false}},
]
test("M7: all four phase prompts carry scoped, operator-declared metadata in user data only, independent of input order",async()=>{
  let prior
  for(const order of [[3,1,2,0],[0,1,2,3]]){
    const flat=scopedActors(order,true), groups=scopedActors(order)
    const debate=await runDebate(flat.bots,"synthetic")
    const split=await runBreakingTeams(groups.bots,"synthetic")
    assert.equal(debate.decision,"consensus");assert.equal(split.decision,"consensus")
    const seen=[...flat.seen,...groups.seen]
    assert.deepEqual([...new Set(seen.map(m=>m.phase))],["debate","formation","local","global"])
    for(const msg of seen){
      const peers=msg.phase!=="local"?expect:msg.self<"p2"?expect.slice(0,2):expect.slice(2)
      assert.deepEqual(msg.roster,peers)
    }
    // Verify the full ordered snapshots, not just array lengths or winner.
    if(prior)assert.deepEqual(seen,prior)
    prior=seen
  }
})

test("M7: undeclared performance stays unknown, speed values are validated, immutable roster cannot overrun a tiny context cap",async()=>{
  const ms=names.slice(0,2).map((name,i)=>({id:"p"+i,name,adapter:"openai-compatible",model:"fast-name",endpoint:origin+"/fixture"}))
  const parse=capabilities=>parseConfig({configVersion:2,members:[{...ms[0],capabilities},ms[1]]}).members[0]
  for(const speed of ["fast","standard","slow"])assert.equal(createParticipant(parse({speed}),()=>undefined).model.capabilities.speed,speed)
  for(const capabilities of [{speed:"instant"},{speed:0},{toolCall:"yes"},{price:3}])assert.throws(()=>parse(capabilities),{code:"INVALID_CONFIG"})
  const calls=[]
  const actors=ms.map(m=>({model:{id:m.id,name:m.name,providerID:noLeak,limit:{context:64},providerModelId:knownId,capabilities:declared},
    async complete(){calls.push(m.id);return "PASS"}}))
  for(const result of [await runDebate(actors,"fixture"),await runBreakingTeams(actors,"fixture")]){
    assert.equal(result.decision,"none");assert.equal(result.recommendation,null)
    assert.ok(result.failures.length>0 && result.failures.every(f=>f.code==="CONTEXT_LIMIT"))
  }
  assert.deepEqual(calls,[])
})
