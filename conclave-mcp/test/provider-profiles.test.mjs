import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname,join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { parseConfig } from "../src/config.ts"
import { createParticipant } from "../src/adapters/factory.ts"
import { Fault } from "../src/policy.ts"

const ids=["p0","p1","p2"], names=["Alpha","Beta","Gamma"], adapters=["openai-compatible","anthropic","gemini"]
const routes=["/v1/chat/completions","/v1/messages","/v1beta/models/fixture-gemini:generateContent"]
const refs=["CONCLAVE_FIXTURE_CHAT_KEY","CONCLAVE_FIXTURE_ANTHROPIC_KEY","CONCLAVE_FIXTURE_GEMINI_KEY"]
const tokens=["synthetic-chat-only","synthetic-anthropic-only","synthetic-gemini-only"]
const profiles=origin=>ids.map((id,i)=>({id,name:names[i],adapter:adapters[i],model:i===2?"fixture-gemini":"fixture-"+id,
  endpoint:origin+routes[i],contextTokens:16000,capabilities:{reasoning:i===0}}))
const invalid=e=>e instanceof Fault&&e.code==="INVALID_CONFIG"

test("M6 profiles: explicit discriminated schema and exact factory; legacy stays Chat-compatible, no vendor/model guessing",async()=>{
  const source=JSON.parse(await readFile(new URL("../examples/providers-v2.json",import.meta.url),"utf8"))
  const configured=parseConfig(source).members
  assert.deepEqual(configured.map(m=>m.adapter),adapters)
  assert.deepEqual(configured.map(m=>m.legacy),[false,false,false])
  for(const m of configured){
    // Constructing descriptors resolves only a supplied synthetic value; no DNS or requests.
    const p=createParticipant(m,name=>name===m.secretRef?"fake-offline":assert.fail("unexpected lookup"))
    assert.equal(p.model.adapter,m.adapter);assert.equal(p.model.providerModelId,m.model)
    assert.equal(p.model.capabilities,undefined);assert.deepEqual(p.model.limit,{output:m.adapter==="anthropic"?16_384:8_192})
  }
  const members=profiles("http://127.0.0.1:1")
  const make=ms=>parseConfig({configVersion:2,members:ms})
  for(const index of [1,2]){
    for(const extra of [{tokenParameter:"max_tokens"},{apiKeyEnv:"OPENAI_API_KEY"},{headers:{"x-custom":"unexpected"}},{endpoint:members[index].endpoint+"?key=no"}]){
      const ms=structuredClone(members);Object.assign(ms[index],extra)
      assert.throws(()=>make(ms),invalid)
    }
    const legacy={members:members.map(({adapter,contextTokens,capabilities,...m})=>m)}
    legacy.members[index].adapter=adapters[index]
    assert.throws(()=>parseConfig(legacy),invalid,"do not downgrade an explicit native protocol to Chat")
  }
  for(const bad of ["google","anthropic-messages","guess-from-host",undefined]) {
    const ms=structuredClone(members);ms[1].adapter=bad
    assert.throws(()=>make(ms),invalid)
  }
  const native=make(members).members
  for(const [i,foreignRef] of [[1,"OPENAI_API_KEY"],[2,"ANTHROPIC_API_KEY"]]){
    let reads=0
    assert.throws(()=>createParticipant({...native[i],secretRef:foreignRef},()=>{reads++;return "unread"}),invalid)
    assert.equal(reads,0)
  }
  const old=parseConfig({members:members.slice(0,2).map(({id,name,model,endpoint})=>({id,name,model,endpoint}))}).members
  assert.ok(old.every(m=>m.adapter==="openai-compatible"&&m.legacy&&m.tokenParameter==="max_tokens"))
  assert.equal(createParticipant(old[1],()=>assert.fail("no key lookup")).model.adapter,"openai-compatible")
  const p=createParticipant(native[0],()=>assert.fail("no lookup"))
  for(const input of [[{role:"tool",content:"ignored"}],[{role:"assistant",content:"x",tool_calls:[]}],[]])
    await assert.rejects(p.complete(input,{signal:new AbortController().signal,maxOutputTokens:3}),e=>e.code==="INVALID_INPUT")
})

test("M6: one mixed-profile debate through MCP stdio sends one native request per member/round, with scoped keys and no fallback or charge on another adapter",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"conclave-profiles-"))
  const calls=[], fixtureErrors=[]
  const modelServer=createServer(async(req,res)=>{
    try{
      const i=routes.indexOf(req.url)
      assert.notEqual(i,-1);assert.equal(req.method,"POST")
      const headers=[req.headers.authorization,req.headers["x-api-key"],req.headers["x-goog-api-key"]]
      assert.deepEqual(headers,ids.map((_,k)=>k!==i?undefined:i===0?"Bearer "+tokens[i]:tokens[i]))
      let body="";for await(const chunk of req) body+=chunk
      const d=JSON.parse(body)
      const user=JSON.parse(i===0?d.messages[1].content:i===1?d.messages[0].content:d.contents[0].parts[0].text)
      const system=i===0?d.messages[0].content:i===1?d.system[0].text:d.systemInstruction.parts[0].text
      assert.equal(user.self,ids[i]);assert.equal(user.context,"explicit mock context")
      assert.ok(!system.includes(user.task)&&!system.includes(user.context));assert.equal(d.tools,undefined)
      assert.deepEqual(user.roster.map(m=>m.contextTokens),[16000,16000,16000])
      assert.deepEqual(user.roster.map(m=>m.capabilities.reasoning),[true,false,false])
      calls.push({id:ids[i],task:user.task,round:user.round})
      if(user.task==="native outage"&&i===1){res.writeHead(503).end("private synthetic failure");return}
      const text=user.round===1?i===0?"PROPOSE:measure the update":"PASS":i===0?"LEAD:verified":"SUPPORT:Alpha:verified"
      let out
      if(i===0){
        assert.equal(d.model,"fixture-p0");assert.equal(d.max_completion_tokens,8000);assert.equal(d.max_tokens,undefined)
        out={choices:[{message:{role:"assistant",content:text},finish_reason:"stop"}],usage:{prompt_tokens:6,completion_tokens:2}}
      }else if(i===1){
        assert.equal(d.model,"fixture-p1");assert.equal(d.max_tokens,8000);assert.ok(req.headers["anthropic-version"])
        out={id:"msg_fixture",type:"message",role:"assistant",model:d.model,content:[{type:"thinking",thinking:"",signature:"opaque"},{type:"text",text}],
          stop_reason:"end_turn",stop_sequence:null,usage:{input_tokens:6,output_tokens:2}}
      }else{
        assert.equal(d.model,undefined);assert.equal(d.generationConfig.maxOutputTokens,8000)
        out={candidates:[{index:0,finishReason:"STOP",content:{role:"model",parts:[{text}]}}],
          usageMetadata:{promptTokenCount:6,candidatesTokenCount:2,totalTokenCount:8}}
      }
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(out))
    }catch(e){fixtureErrors.push(e);res.writeHead(400).end()}
  })
  modelServer.listen(0,"127.0.0.1");await once(modelServer,"listening")
  const client=new Client({name:"profile-contract",version:"1"})
  t.after(async()=>{
    try{await client.close()}finally{const closed=once(modelServer,"close");modelServer.close();modelServer.closeAllConnections();await closed
      await rm(dir,{recursive:true,force:true})}
  })
  const origin=`http://127.0.0.1:${modelServer.address().port}`
  const members=profiles(origin).map((m,i)=>({...m,secretRef:refs[i],...(i===0?{tokenParameter:"max_completion_tokens"}:{})}))
  const path=join(dir,"config.json"),cfg={configVersion:2,rounds:2,policy:{parallel:3,maxCalls:6,retries:0},members}
  await writeFile(path,JSON.stringify(cfg))
  const env={PATH:dirname(process.execPath),HOME:dir,USERPROFILE:dir,TMPDIR:dir,TEMP:dir,CONCLAVE_CONFIG:path,
    CONCLAVE_SECRET_ORIGINS:JSON.stringify(Object.fromEntries(refs.map(ref=>[ref,origin]))),...Object.fromEntries(refs.map((ref,i)=>[ref,tokens[i]]))}
  const transport=new StdioClientTransport({cwd:dir,command:process.execPath,args:[fileURLToPath(new URL("../src/server.ts",import.meta.url))],stderr:"pipe",env})
  let stderr="";transport.stderr.on("data",chunk=>{stderr=(stderr+chunk).slice(-4096)})
  await client.connect(transport);await client.listTools()
  async function call(task){
    return client.callTool({name:"deliberate_v2",arguments:{task,context:"explicit mock context"}})
  }
  for(const [task,coverage,observed] of [["native controls","complete",48],["native outage","partial",32]]){
    const r=await call(task)
    assert.deepEqual(fixtureErrors,[])
    assert.notEqual(r.isError,true)
    const data=r.structuredContent
    assert.deepEqual(JSON.parse(r.content[0].text),data)
    assert.deepEqual([data.coverage,data.decision,data.recommendation.participantId,data.budget.calls,data.budget.observedTokens],
      [coverage,"consensus","p0",6,observed])
    assert.deepEqual(calls.filter(c=>c.task===task).map(c=>c.id+":"+c.round).sort(),["p0:1","p0:2","p1:1","p1:2","p2:1","p2:2"])
    assert.ok(tokens.every(key=>!JSON.stringify(r).includes(key)&&!stderr.includes(key)))
    if(coverage==="partial") assert.ok(data.failures.every(f=>f.participantId==="p1"&&f.code==="PROVIDER_UNAVAILABLE"))
  }
  // Reloaded wrong profile-specific field must fail before *any* dispatch.
  cfg.members[1].tokenParameter="max_tokens";await writeFile(path,JSON.stringify(cfg))
  const bad=await call("never dispatched")
  assert.equal(bad.isError,true);assert.equal(bad.structuredContent.error.code,"INVALID_CONFIG");assert.equal(calls.length,12)
})
