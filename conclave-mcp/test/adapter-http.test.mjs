import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import test from "node:test"
import { createParticipant } from "../src/adapters/openai-compatible.ts"
import { RESPONSE_BYTES } from "../src/adapters/http-json.ts"
import { parseConfig } from "../src/config.ts"
import { parseSecretOrigins } from "../src/adapters/secret-origins.ts"
import { Fault } from "../src/policy.ts"

async function fixture(t, handler) {
  const server=createServer((req,res)=>{ void Promise.resolve(handler(req,res)).catch(()=>res.destroy()) })
  server.listen(0,"127.0.0.1")
  await once(server,"listening")
  t.after(async()=>{ const closed=once(server,"close"); server.close(); server.closeAllConnections(); await closed })
  return `http://127.0.0.1:${server.address().port}/v1/chat/completions`
}
function participant(url, legacy=false, key="synthetic-secret-marker") {
  const members=["a","b"].map(id=>({id,name:id.toUpperCase(),model:"test/"+id,endpoint:url,tokenParameter:"max_completion_tokens",
    ...(legacy ? {apiKeyEnv:"CONCLAVE_KEY_A"} : {adapter:"openai-compatible",secretRef:"CONCLAVE_KEY_A"})}))
  return createParticipant(parseConfig(legacy ? {members} : {configVersion:2,members}).members[0],()=>key,parseSecretOrigins(JSON.stringify({CONCLAVE_KEY_A:new URL(url).origin})))
}
const messages=[{role:"system",content:"test only"},{role:"user",content:"a synthetic task"}]
const call=(p, extra={})=>p.complete(messages,{signal:new AbortController().signal,maxOutputTokens:90,...extra})
const payload=(content="PASS",finish="stop",rest={})=>({choices:[{message:{role:"assistant",content,...rest},finish_reason:finish}]})
const codeIs=code=>e=>e instanceof Fault && e.code===code && !e.message.includes("secret-marker")

test("adapter HTTP: typed Chat Completions request with selected token parameter, observed actual bytes/usage", async t=>{
  let got
  const data={...payload("PROPOSE:test"),usage:{prompt_tokens:15,completion_tokens:4}}, body=JSON.stringify(data)
  const url=await fixture(t,async(req,res)=>{
    let text=""; for await(const part of req) text+=part
    got={auth:req.headers.authorization,path:req.url,method:req.method,data:JSON.parse(text)}
    res.writeHead(200,{"content-type":"application/json;charset=UTF-8"}).end(body)
  })
  let bytes=0,usage
  assert.equal(await call(participant(url),{onBytes:n=>bytes+=n,onUsage:u=>usage=u}),"PROPOSE:test")
  assert.deepEqual(got,{auth:"Bearer synthetic-secret-marker",path:"/v1/chat/completions",method:"POST",
    data:{model:"test/a",messages,max_completion_tokens:90,stream:false}})
  assert.equal(bytes,Buffer.byteLength(body))
  assert.deepEqual(usage,{inputTokens:15,outputTokens:4})
})

test("adapter HTTP: reject key recipient change and oversized outgoing envelope before any socket or credential transfer", async t=>{
  let requests=0,lookups=0
  const url=await fixture(t,(_req,res)=>{requests++;res.end("{}")})
  const c=parseConfig({members:["a","b"].map(id=>({id,name:id,model:id,endpoint:url,apiKeyEnv:"CONCLAVE_KEY_A"}))})
  const grants=parseSecretOrigins('{"CONCLAVE_KEY_A":"https://trusted.example"}')
  assert.throws(()=>createParticipant(c.members[0],()=>{lookups++;return "synthetic-secret-marker"},grants),codeIs("INVALID_CONFIG"))
  assert.equal(lookups,0)
  const p=participant(url)
  await assert.rejects(p.complete([{role:"user",content:"X".repeat(513*1024)}],{maxOutputTokens:1,signal:new AbortController().signal}),codeIs("CONTEXT_LIMIT"))
  assert.equal(requests,0)
})

test("adapter HTTP: 401/403/429/500/503/redirect typed; bodies suppressed, no retries or redirected credentials", async t=>{
  let secondCalls=0,requests=0,status=401
  const other=await fixture(t,(_req,res)=>{secondCalls++;res.end("can't happen")})
  const url=await fixture(t,(_req,res)=>{requests++;res.writeHead(status,{location:other,"retry-after":"3"}).end("secret-marker in provider body")})
  const p=participant(url)
  for (const [s,code,retry] of [[401,"PROVIDER_AUTH"],[403,"PROVIDER_AUTH"],[429,"PROVIDER_RATE_LIMIT",3000],
    [500,"PROVIDER_HTTP"],[503,"PROVIDER_UNAVAILABLE",3000],[307,"PROVIDER_PROTOCOL"]]) {
    status=s
    await assert.rejects(call(p),e=>codeIs(code)(e)&&e.retryAfterMs===retry)
  }
  assert.equal(requests,6)
  assert.equal(secondCalls,0)
})

test("adapter HTTP: unsolicited protocol upgrade is rejected and its socket is closed", {timeout:3000},async t=>{
  let released
  const disconnected=new Promise(ok=>released=ok)
  const url=await fixture(t,(_req,res)=>{
    const socket=res.socket
    socket.once("close",released)
    socket.write("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: custom\r\n\r\n")
  })
  await assert.rejects(call(participant(url)),codeIs("PROVIDER_PROTOCOL"))
  await disconnected
})

test("adapter HTTP: strict stop, no tool-calls/refusals/unknown signals; legacy absence only; invalid UTF-8/JSON do not vote", async t=>{
  let body
  const url=await fixture(t,(_req,res)=>res.end(body))
  const p=participant(url), old=participant(url,true)
  for(const [reason,code] of [["length","PROVIDER_TRUNCATED"],["content_filter","PROVIDER_REFUSED"],["tool_calls","PROVIDER_PROTOCOL"],
    ["function_call","PROVIDER_PROTOCOL"],["unknown","PROVIDER_PROTOCOL"],[null,"PROVIDER_PROTOCOL"]]) {
    let usage
    body=JSON.stringify({...payload("PROPOSE:not a complete ballot",reason),usage:{prompt_tokens:3,completion_tokens:90}})
    await assert.rejects(call(p,{onUsage:u=>usage=u}),codeIs(code))
    assert.deepEqual(usage,{inputTokens:3,outputTokens:90},"tokens of a discarded reply were still billed")
    await assert.rejects(call(old),codeIs(code))
  }
  // Reasoning that uses the whole cap leaves no visible content at all.
  body=JSON.stringify(payload(null,"length")); await assert.rejects(call(p),codeIs("PROVIDER_TRUNCATED"))
  body=JSON.stringify(payload(null,"stop",{refusal:"refused"})); await assert.rejects(call(p),codeIs("PROVIDER_REFUSED"))
  for(const tool_calls of [[],null]) { body=JSON.stringify(payload("PASS","stop",{tool_calls})); assert.equal(await call(p),"PASS") }
  body=JSON.stringify(payload("<think>\nPROPOSE:private draft\n</think>\n\nPASS","stop",{reasoning_content:"private"}))
  assert.equal((await call(p)).trim(),"PASS")
  body=JSON.stringify({choices:[{message:{content:"PASS"}}]})
  await assert.rejects(call(p),codeIs("PROVIDER_PROTOCOL"))
  assert.equal(await call(old),"PASS")
  for(const bad of [JSON.stringify(payload("")),JSON.stringify(payload("PASS","stop",{tool_calls:[{}]})),
    JSON.stringify(payload("PASS","stop",{role:"user"})),JSON.stringify(payload("PASS","stop",{tool_calls:"call"})),
    JSON.stringify(payload("<think>only a draft</think>")),
    JSON.stringify({...payload(),choices:[...payload().choices,...payload().choices]}),JSON.stringify(payload("\udfff")),
    "{secret-marker",Buffer.concat([Buffer.from('{"data":"'),Buffer.from([0xff]),Buffer.from('"}')])]) {
    body=bad; await assert.rejects(call(p),codeIs("PROVIDER_PROTOCOL"))
  }
})

test("adapter HTTP: aborts oversized fixed/chunked bodies pre-JSON and rejects oversize ballot, never returns a clipped vote", async t=>{
  let mode="fixed", finish
  const url=await fixture(t,(_req,res)=>{
    if(mode==="fixed") { res.writeHead(200,{"content-length":RESPONSE_BYTES+1});res.flushHeaders();return }
    if(mode==="chunked") {res.once("close",()=>finish()); res.writeHead(200);res.write(Buffer.alloc(RESPONSE_BYTES,0x20));res.write("X");return}
    res.end(JSON.stringify(payload(mode==="chars"?"X".repeat(8001):"界".repeat(6000))))
  })
  const p=participant(url);let bytes=0
  await assert.rejects(call(p,{onBytes:n=>bytes+=n}),codeIs("RESPONSE_LIMIT"))
  assert.equal(bytes,0)
  mode="chunked"; const closed=new Promise(ok=>finish=ok)
  await assert.rejects(call(p),codeIs("RESPONSE_LIMIT")); await closed
  for(mode of ["chars","utf8"])await assert.rejects(call(p),codeIs("RESPONSE_LIMIT"))
})

test("adapter HTTP: abort before request or while response stalls closes socket; no partial bytes become a ballot", {timeout:5000},async t=>{
  let arrived,departed,count=0
  const started=new Promise(ok=>arrived=ok), closed=new Promise(ok=>departed=ok)
  const url=await fixture(t,(_req,res)=>{count++;res.once("close",departed);res.writeHead(200);res.write('{"choices":[');arrived()})
  const p=participant(url)
  await assert.rejects(call(p,{signal:AbortSignal.abort(new Error("secret-marker"))}),codeIs("CANCELLED"))
  assert.equal(count,0)
  const ctl=new AbortController(), wait=call(p,{signal:ctl.signal})
  await started
  ctl.abort(new Fault("PROVIDER_TIMEOUT"))
  await assert.rejects(wait,codeIs("PROVIDER_TIMEOUT"));await closed
  assert.equal(count,1)
})

test("adapter HTTP: an echoed bearer never enters model history; short placeholders match complete tokens only", async t=>{
  let content = ""
  const url = await fixture(t,(req,res)=>res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(
    payload(content || "PROPOSE:output " + req.headers.authorization))))
  await assert.rejects(call(participant(url)),codeIs("PROVIDER_PROTOCOL"))
  const short = participant(url,false,"cat")
  content="PROPOSE:educate the team"
  assert.equal(await call(short),content)
  content="PROPOSE:cat."
  await assert.rejects(call(short),codeIs("PROVIDER_PROTOCOL"))
})
