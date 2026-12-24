import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import test from "node:test"
import { createAnthropicParticipant } from "../src/adapters/anthropic.ts"
import { RESPONSE_BYTES } from "../src/adapters/http-json.ts"
import { parseSecretOrigins } from "../src/adapters/secret-origins.ts"
import { parseConfig } from "../src/config.ts"
import { Fault } from "../src/policy.ts"

const fakeKey = "fixture-anthropic-key"
const ref = "CONCLAVE_KEY_CLAUDE_FIXTURE"
const prompt = [{role:"system",content:"static instructions"},{role:"user",content:"a synthetic task"}]
const text = value => ({type:"text",text:value})
const message = (patch = {}) => ({type:"message",role:"assistant",stop_reason:"end_turn",stop_sequence:null,content:[text("PASS")],...patch})
const member = (endpoint,secretRef = ref) => parseConfig({configVersion:2,members:["a","b"].map(id =>
  ({adapter:"anthropic",id,name:id,endpoint,secretRef,model:"synthetic-claude"}))}).members[0]
const grantsFor = url => parseSecretOrigins(JSON.stringify({[ref]:new URL(url).origin}))
const participant = url => createAnthropicParticipant(member(url),name => name === ref ? fakeKey : undefined,grantsFor(url))
const call = (p, input=prompt, options={}) => p.complete(input,{signal:new AbortController().signal,maxOutputTokens:95,...options})
const fault = code => e => e instanceof Fault && e.code === code && !e.message.includes(fakeKey)

async function local(t,handle) {
  const server = createServer((req,res)=>{void Promise.resolve(handle(req,res)).catch(()=>res.destroy())})
  server.listen(0,"127.0.0.1")
  await once(server,"listening")
  t.after(async()=>{const done=once(server,"close");server.close();server.closeAllConnections();await done})
  return `http://127.0.0.1:${server.address().port}/v1/messages`
}

test("Anthropic Messages: direct text contract, separate trusted system, one scoped header, cache-aware usage + body bytes", async t => {
  const body=JSON.stringify(message({content:[text("PROPOSE:"),text("föo")],
    usage:{input_tokens:12,cache_read_input_tokens:7,cache_creation_input_tokens:2,output_tokens:6}}))
  let got
  const url=await local(t,async(req,res)=>{
    let data="";for await(const chunk of req) data+=chunk
    got={method:req.method,path:req.url,version:req.headers["anthropic-version"],key:req.headers["x-api-key"],
      bearer:req.headers.authorization,body:JSON.parse(data)}
    res.writeHead(200,{"content-type":"application/json"}).end(body)
  })
  const input=[...prompt,{role:"assistant",content:"old response"},{role:"user",content:"current task"}]
  let bytes=0, usage
  assert.equal(await call(participant(url),input,{onBytes:n=>bytes+=n,onUsage:v=>usage=v}),"PROPOSE:föo")
  assert.deepEqual(got,{method:"POST",path:"/v1/messages",version:"2026-10-21",key:fakeKey,bearer:undefined,
    body:{model:"synthetic-claude",system:[text("static instructions")],messages:input.slice(1),max_tokens:95,stream:false}})
  assert.equal(bytes,Buffer.byteLength(body))
  assert.deepEqual(usage,{inputTokens:21,outputTokens:6})
})

test("Anthropic Messages: vendor origin is fixed; alternate resources and unbound recipients rejected before secret lookup", () => {
  let reads=0
  const lookup = name => {reads++;assert.equal(name,"ANTHROPIC_API_KEY");return fakeKey}
  const vendor="https://api.anthropic.com/v1/messages"
  const p=createAnthropicParticipant(member(vendor,"ANTHROPIC_API_KEY"),lookup)
  assert.equal(p.model.providerID,"api.anthropic.com")
  assert.equal(reads,1) // construction only; no DNS or vendor request
  assert.throws(()=>createAnthropicParticipant({...member(vendor),secretRef:undefined},lookup),fault("INVALID_CONFIG"))
  for(const [url,name,grants] of [
    ["https://gateway.example/v1/messages","ANTHROPIC_API_KEY",undefined],
    ["http://127.0.0.1/v1/messages","ANTHROPIC_API_KEY",undefined],
    [vendor+"/batches","ANTHROPIC_API_KEY",undefined],
    ["https://gateway.example/v1/messages",ref,undefined],
  ]) {
    assert.throws(()=>createAnthropicParticipant(member(url,name),lookup,grants),fault("INVALID_CONFIG"))
  }
  assert.equal(reads,1)
})

test("Anthropic Messages: unknown roles, elevated mid-turn system, trailing prefill, empty input or bad token budget never reach HTTP", async t => {
  let hits=0
  const url=await local(t,(_req,res)=>{hits++;res.end("{}")}),p=participant(url)
  for(const bad of [[],[prompt[0]],[{role:"tool",content:"PASS"}],[{role:"assistant",content:"prefill"},prompt[1]],
    [...prompt,{role:"system",content:"not allowed"},prompt[1]],[...prompt,{role:"assistant",content:"prefill"}],
    [{role:"user",content:[]}],[{role:"user",content:" "}],[null]]) {
    await assert.rejects(call(p,bad),fault("INVALID_INPUT"))
  }
  await assert.rejects(call(p,prompt,{maxOutputTokens:0}),fault("INVALID_INPUT"))
  await assert.rejects(call(p,[{role:"user",content:"x".repeat(513*1024)}]),fault("CONTEXT_LIMIT"))
  assert.equal(hits,0)
})

test("Anthropic Messages: incomplete/refused/tool/mixed envelopes cannot produce a ballot; echoed key never enters output", async t => {
  let response
  const url=await local(t,(_req,res)=>res.end(JSON.stringify(response))),p=participant(url)
  for(const [code,reasons] of [["PROVIDER_TRUNCATED",["max_tokens","model_context_window_exceeded"]],["PROVIDER_REFUSED",["refusal"]],
    ["PROVIDER_PROTOCOL",["tool_use","pause_turn","stop_sequence","schema_enforcement_failed","unknown",null,undefined]]]) for(const reason of reasons) {
    let usage
    response=message({stop_reason:reason,usage:{input_tokens:5,output_tokens:95}})
    await assert.rejects(call(p,prompt,{onUsage:u=>usage=u}),fault(code))
    assert.deepEqual(usage,{inputTokens:5,outputTokens:95},"tokens of a discarded reply were still billed")
  }
  for(const patch of [{type:"error"},{role:"user"},{stop_sequence:"end"},{content:[]},{content:[text(" ")]},
    {content:[text("PASS"),{type:"tool_use",id:"fixture"}]},{content:[{type:"thinking",thinking:"PASS"}]},{content:[null,text("PASS")]},
    {content:[{type:"text",text:123}]},{content:[text("PROPOSE: "+fakeKey.slice(0,8)),text(fakeKey.slice(8))]}]) {
    response=message(patch)
    await assert.rejects(call(p),fault("PROVIDER_PROTOCOL"))
  }
  response=message({usage:{input_tokens:12,cache_read_input_tokens:-1,output_tokens:4}})
  let usage
  assert.equal(await call(p,prompt,{onUsage:u=>usage=u}),"PASS")
  assert.deepEqual(usage,{inputTokens:undefined,outputTokens:4})
})

test("Anthropic Messages: a model that thinks by default can vote; its reasoning never reaches the ballot", async t => {
  let response
  const url=await local(t,(_req,res)=>res.end(JSON.stringify(response))),p=participant(url)
  for(const content of [[{type:"thinking",thinking:"",signature:"opaque"},text("PASS")],
    [{type:"thinking",thinking:"PRIVATE REASONING",signature:"opaque"},{type:"redacted_thinking",data:"opaque"},text("PA"),text("SS")]]) {
    response=message({content})
    assert.equal(await call(p),"PASS")
  }
})

test("Anthropic Messages: byte limits before JSON/after decoding; status failures redacted, no redirect or retries", async t => {
  let mode="response",hits=0,redirectHits=0
  const other=await local(t,(_req,res)=>{redirectHits++;res.end("{}")})
  const url=await local(t,(_req,res)=>{
    hits++
    if(mode==="response"){res.writeHead(200,{"content-length":RESPONSE_BYTES+1});res.flushHeaders();return}
    if(mode==="chars" || mode==="utf8"){res.end(JSON.stringify(message({content:[text(mode==="chars"?"x".repeat(8001):"界".repeat(6000))]})));return}
    if(mode==="bad-json"){res.end("{"+fakeKey);return}
    res.writeHead(mode==="redirect"?307:401,{location:other}).end(fakeKey)
  }),p=participant(url)
  for(const [kind,code] of [["response","RESPONSE_LIMIT"],["chars","RESPONSE_LIMIT"],["utf8","RESPONSE_LIMIT"],
      ["redirect","PROVIDER_PROTOCOL"],["auth","PROVIDER_AUTH"],["bad-json","PROVIDER_PROTOCOL"]]){
    mode=kind;await assert.rejects(call(p),fault(code))
  }
  assert.equal(hits,6)
  assert.equal(redirectHits,0)
})

test("Anthropic Messages: pre-abort emits no request; in-flight abort closes stalled stream without returning partial text", {timeout:5000}, async t => {
  let start,end,hits=0
  const started=new Promise(r=>start=r),closed=new Promise(r=>end=r)
  const url=await local(t,(_req,res)=>{hits++;res.once("close",end);res.write('{"content":[');start()}),p=participant(url)
  await assert.rejects(call(p,prompt,{signal:AbortSignal.abort(new Error(fakeKey))}),fault("CANCELLED"))
  assert.equal(hits,0)
  const controller=new AbortController()
  const waiting=call(p,prompt,{signal:controller.signal})
  await started
  controller.abort(new Fault("PROVIDER_TIMEOUT"))
  await assert.rejects(waiting,fault("PROVIDER_TIMEOUT"))
  await closed
  assert.equal(hits,1)
})
