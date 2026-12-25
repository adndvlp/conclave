import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { runDebate } from "../src/debate.ts"
import { createGeminiParticipant } from "../src/adapters/gemini.ts"
import { parseSecretOrigins } from "../src/adapters/secret-origins.ts"

const id="gemini-fixture", route="/v1beta/models/"+id+":generateContent"
const history=[{role:"system",content:"static protocol"},{role:"user",content:"one"},{role:"assistant",content:"prior reply"},{role:"user",content:"two"}]
const basic=[{role:"user",content:"fixture"}]
const options=()=>({maxOutputTokens:17,signal:new AbortController().signal})
const m=(origin,overrides={})=>({adapter:"gemini",id:"g",name:"G",model:id,endpoint:origin+route,legacy:false,allowPrivateNetwork:false,...overrides})
const grant=origin=>parseSecretOrigins(JSON.stringify({CONCLAVE_KEY_G:origin}))
const stop=(parts=[{text:"PASS"}])=>({candidates:[{index:0,finishReason:"STOP",content:{role:"model",parts}}]})
const code=c=>e=>e.code===c && !e.message.includes("private-marker")

async function fixture(t) {
  const requests=[]
  const state={status:200,response:stop(),headers:{}}
  const server=createServer(async(req,res)=>{
    const chunks=[]
    for await(const chunk of req)chunks.push(chunk)
    const request={method:req.method,url:req.url,headers:req.headers,data:JSON.parse(Buffer.concat(chunks))}
    requests.push(request)
    const v=typeof state.response==="function"?state.response(request):state.response
    res.writeHead(state.status,{"content-type":"application/json",...state.headers}).end(JSON.stringify(v))
  })
  await new Promise((r,j)=>server.once("error",j).listen(0,"127.0.0.1",r))
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r))})
  return {origin:"http://127.0.0.1:"+server.address().port,state,requests}
}

test("M6 Gemini: exact generateContent route, roles, key header and usage; thought fragments do not enter the ballot",async t=>{
  const {origin,state,requests}=await fixture(t)
  const model=m(origin,{secretRef:"CONCLAVE_KEY_G",contextTokens:4096,capabilities:{reasoning:true}})
  const p=createGeminiParticipant(model,name=>{assert.equal(name,"CONCLAVE_KEY_G");return "synthetic-gemini-key"},grant(origin))
  state.response={...stop([{thought:true,text:"NOT A BALLOT",thoughtSignature:"hidden fixture sig"},{text:"PA"},{text:"SS",thoughtSignature:"never forward"}]),
    usageMetadata:{promptTokenCount:12,candidatesTokenCount:3,thoughtsTokenCount:2,totalTokenCount:17,unknown:"private-marker"},
    promptFeedback:{safetyRatings:[{blocked:false}]}}
  let bytes=0;const usage=[]
  assert.equal(await p.complete(history,{...options(),onBytes:n=>bytes+=n,onUsage:u=>usage.push(u)}),"PASS")
  assert.equal(bytes,Buffer.byteLength(JSON.stringify(state.response)))
  assert.deepEqual(usage,[{inputTokens:12,outputTokens:5}])
  assert.deepEqual(p.model,{id:"g",name:"G",providerID:"127.0.0.1",adapter:"gemini",providerModelId:id,limit:{context:4096,output:2048},capabilities:{reasoning:true}})
  const r=requests[0]
  assert.deepEqual([r.method,r.url,r.headers["x-goog-api-key"],r.headers.authorization],["POST",route,"synthetic-gemini-key",undefined])
  assert.deepEqual(r.data,{systemInstruction:{parts:[{text:"static protocol"}]},
    contents:[{role:"user",parts:[{text:"one"}]},{role:"model",parts:[{text:"prior reply"}]},{role:"user",parts:[{text:"two"}]}],
    generationConfig:{maxOutputTokens:17}})
  state.response={...stop(),usageMetadata:{promptTokenCount:-1,candidatesTokenCount:"3",totalTokenCount:"private-marker"}}
  await p.complete(basic,{...options(),onUsage:u=>usage.push(u)})
  assert.equal(Object.hasOwn(requests[1].data,"systemInstruction"),false)
  assert.equal(usage.length,1)
})

test("M6 Gemini: wrong operation, model path, origin grant or message sequence fails closed",async t=>{
  const {origin,requests}=await fixture(t)
  let lookups=0
  const key=()=>{lookups++;return "synthetic-gemini-key"}
  for(const member of [
    m(origin,{endpoint:origin+"/v1beta/models/not-that-model:generateContent"}),
    m(origin,{endpoint:origin+route.replace(":generateContent",":streamGenerateContent")}),
    m(origin,{endpoint:origin+"/unrelated/.."+route}), m(origin,{endpoint:origin+route+"?key=private-marker"}),
    m(origin,{model:"models/"+id}),m(origin,{model:"bad/name"}),m(origin,{secretRef:"GEMINI_API_KEY"}),
    m(origin,{secretRef:"CONCLAVE_KEY_G"}), m("https://generativelanguage.googleapis.com")
  ])assert.throws(()=>createGeminiParticipant(member,key),code("INVALID_CONFIG"))
  assert.equal(lookups,0)
  const p=createGeminiParticipant(m(origin),key)
  for(const messages of [[],[{role:"system",content:"only"}], [...basic,{role:"system",content:"late system"}],
    [{role:"assistant",content:"first"}], [...basic,{role:"tool",content:"external"}], [...basic,{role:"assistant",content:"last"}],
    [...basic,...basic], [{role:"user",content:"  "}], [{role:"user",content:"\ud800"}]]) {
    await assert.rejects(p.complete(messages,options()),code("INVALID_INPUT"))
  }
  for(const n of [0,-1,1.5,65537])await assert.rejects(p.complete(basic,{...options(),maxOutputTokens:n}),code("INVALID_INPUT"))
  assert.equal(requests.length,0)
})

test("M6 Gemini: only an unblocked, complete single model answer can vote; no tools, media, unknown parts or credential echoes",async t=>{
  const {origin,state}=await fixture(t)
  const p=createGeminiParticipant(m(origin,{secretRef:"CONCLAVE_KEY_G"}),()=>"private-marker-key",grant(origin))
  const good=stop(), c=good.candidates[0]
  for(const response of [
    {},{candidates:[]},{error:{message:"private-marker"},...good},{candidates:[c,c]},
    ...["MALFORMED_FUNCTION_CALL","OTHER","UNKNOWN",null,undefined].map(finishReason=>({candidates:[{...c,finishReason}]})),
    {candidates:[{...c,index:3}]},{candidates:[{...c,content:{...c.content,role:"user"}}]},
    {candidates:[{...c,safetyRatings:[{blocked:"unknown"}]}]},
    stop([{functionCall:{name:"not_requested"}}]),stop([{text:"PASS",executableCode:{code:"not executed"}}]),
    stop([{text:"PASS",inlineData:{mimeType:"text/plain",data:""}}]),stop([{text:"PASS",unknownUnionArm:true}]),
    stop([{thought:true,text:"PASS"}]),stop([{text:"private-marker"},{text:"-key"}]),stop([{text:"   "}]),
    stop([{text:"PASS",thoughtSignature:4}]),stop([{text:"\udfff"}]),stop([])
  ]){
    state.response=response
    await assert.rejects(p.complete(basic,options()),code("PROVIDER_PROTOCOL"))
  }
  for(const [response,want] of [[{candidates:[{index:0,finishReason:"MAX_TOKENS",content:{role:"model"}}]},"PROVIDER_TRUNCATED"],
    [{candidates:[{...c,finishReason:"MAX_TOKENS"}]},"PROVIDER_TRUNCATED"],[{candidates:[{finishReason:"SAFETY"}]},"PROVIDER_REFUSED"],
    [{promptFeedback:{blockReason:"SAFETY"}},"PROVIDER_REFUSED"],[{...good,promptFeedback:{blockReason:"UNKNOWN"}},"PROVIDER_REFUSED"],
    [{...good,promptFeedback:{safetyRatings:[{blocked:true}]}},"PROVIDER_REFUSED"]]){
    const usage=[]
    state.response={...response,usageMetadata:{promptTokenCount:4,candidatesTokenCount:0,thoughtsTokenCount:17}}
    await assert.rejects(p.complete(basic,{...options(),onUsage:u=>usage.push(u)}),code(want))
    assert.deepEqual(usage,[{inputTokens:4,outputTokens:17}],"tokens of a discarded reply were still billed")
  }
  for(const text of ["a".repeat(8001),"界".repeat(6000)]){
    state.response=stop([{text}]);await assert.rejects(p.complete(basic,options()),code("RESPONSE_LIMIT"))
  }
})

test("M6 Gemini: native auth/limit/server errors are redacted; no automatic retry or redirected POST",async t=>{
  const {origin,state,requests}=await fixture(t), second=await fixture(t)
  const p=createGeminiParticipant(m(origin),()=>{throw Error("unrequested key lookup")})
  state.headers={location:second.origin+route,"retry-after":"2"};state.response={message:"private-marker"}
  for(const [status,want] of [[401,"PROVIDER_AUTH"],[429,"PROVIDER_RATE_LIMIT"],[503,"PROVIDER_UNAVAILABLE"],[500,"PROVIDER_HTTP"],[307,"PROVIDER_PROTOCOL"]]){
    state.status=status
    await assert.rejects(p.complete(basic,options()),e=>code(want)(e) && ((status!==429&&status!==503)||e.retryAfterMs===2000))
  }
  assert.equal(requests.length,5);assert.equal(second.requests.length,0)
})

test("M6 Gemini: full advisory debate over loopback sends 4 scoped requests, returns verified Alpha proposal",async t=>{
  const {origin,state,requests}=await fixture(t)
  state.response=req=>{
    const {self,round}=JSON.parse(req.data.contents.at(-1).parts[0].text)
    return stop([{text:round===1?"PROPOSE:plan "+self:self==="a"?"LEAD:tested":"SUPPORT:Alpha:verified"}])
  }
  const models=[["a","Alpha"],["b","Beta"]].map(([id,name])=>createGeminiParticipant(m(origin,{id,name}),()=>undefined))
  const r=await runDebate(models,"synthetic debate")
  assert.deepEqual([r.coverage,r.decision,r.stopReason,r.recommendation?.participantId,r.recommendation?.proposal],
    ["complete","consensus","quorum","a","plan a"])
  assert.deepEqual(requests.map(r=>r.url),Array(4).fill(route))
  assert.ok(requests.every(r=>JSON.parse(r.data.contents.at(-1).parts[0].text).task==="synthetic debate"))
})
