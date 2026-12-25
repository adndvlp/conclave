// Run explicitly with a pinned release binary, never an auto-downloaded plugin.
import assert from "node:assert/strict"
import {execFile,spawn} from "node:child_process"
import {once} from "node:events"
import {mkdtemp,mkdir,rm,writeFile,cp} from "node:fs/promises"
import {createServer} from "node:http"
import {tmpdir} from "node:os"
import {join,resolve} from "node:path"
import test from "node:test"
import {setTimeout as delay} from "node:timers/promises"
import {promisify} from "node:util"
import {fixture,V2} from "./fixtures/v2-stdio.mjs"

const release="2.6.7", executable=process.argv[2] && resolve(process.argv[2])
if(!executable) throw Error("Pass the installed OpenCode 2.6.7 executable")
test("real OpenCode 2.6.7: host-only confirmation changes only the next chosen session turn", {timeout:75000},async t=>{
  const d=await mkdtemp(join(tmpdir(),"conclave-host-handoff-"))
  t.after(()=>rm(d,{recursive:true,force:true}))
  const env={PATH:process.env.PATH,HOME:d,USERPROFILE:d,TMPDIR:d,TMP:d,TEMP:d,
    XDG_CONFIG_HOME:join(d,"cfg"),XDG_DATA_HOME:join(d,"data"),XDG_CACHE_HOME:join(d,"cache"),XDG_STATE_HOME:join(d,"state"),
    FIXTURE_KEY:"local-only",OPENCODE_DISABLE_AUTOUPDATE:"true",OPENCODE_DISABLE_MODELS_FETCH:"true",
    OPENCODE_PERMISSION:'{"*":"deny"}',HTTP_PROXY:"http://127.0.0.1:1",HTTPS_PROXY:"http://127.0.0.1:1",NO_PROXY:"127.0.0.1,localhost"}
  const cli=async(...args)=>{
    try{return (await promisify(execFile)(executable,args,{cwd:d,env,timeout:20000,maxBuffer:2e6})).stdout}
    catch(e){throw Error("OpenCode fixture operation failed: "+args[0]+" ("+(e.code??"unknown")+")")}
  }
  assert.equal((await cli("--version")).trim(),"opencode v"+release)
  // Private test bridge: one actual SDK request per allowed session. Not an operator UI.
  const f=await fixture(t),scoped=new Map(),receipts=[]
  const direct=createServer(async(req,res)=>{
    try {
      assert.equal(req.method,"POST");assert.equal(req.url,"/mcp-fixture")
      let body="";for await(const c of req){body+=c;assert.ok(body.length<1024)}
      const {sessionID,request}=JSON.parse(body),task=scoped.get(sessionID)
      assert.ok(task);assert.deepEqual(request,{name:V2,arguments:{task}})
      scoped.delete(sessionID)
      const reply=await f.call(V2,task)
      assert.equal(f.validate(reply.structuredContent).valid,true)
      assert.equal(reply.structuredContent.recommendation.participantId,"p0")
      receipts.push(reply.structuredContent.requestId);res.end(JSON.stringify(reply))
    }catch{res.writeHead(400).end("{}")}
  })
  direct.listen(0,"127.0.0.1");await once(direct,"listening")
  t.after(async()=>{direct.closeAllConnections();await new Promise(r=>direct.close(r))})
  const p=join(d,"plugin")
  await mkdir(p)
  await cp(new URL("../src/",import.meta.url),join(p,"src"),{recursive:true})
  // No install/registry/auth: use the reviewed package's already-locked Zod dependency.
  await mkdir(join(p,"node_modules"));await cp(new URL("../node_modules/zod/",import.meta.url),join(p,"node_modules","zod"),{recursive:true})
  await writeFile(join(p,"package.json"),JSON.stringify({name:"opencode-conclave-handoff-fixture",type:"module",exports:"./index.ts"}))
  // Test-only commands stand in for UI events. Never install these fixture
  // commands as a real host UI or interpret a model invocation as consent.
  await writeFile(join(p,"index.ts"),`import {createOpenCodeHandoff} from "./src/host/opencode/handoff.ts";
    export default {id:"conclave-handoff-fixture",async setup(ctx){
      const offers=new Map(),approved=new Set();
      const handoff=createOpenCodeHandoff(ctx,{enabled:true,targets:[{participantId:"p0",providerID:"fixture",id:"executor"}],
        clientForSession:sessionID=>({callTool:async(request,_schema,options)=>{
          const res=await fetch("http://127.0.0.1:${direct.address().port}/mcp-fixture",{method:"POST",body:JSON.stringify({sessionID,request}),signal:options.signal});
          if(!res.ok)throw Error("fixture refused");return res.json()}}),
        authorize:async target=>approved.delete(target.sessionID)});
      await ctx.command.transform(editor=>{for(const action of ["stage","confirm","deny"])editor.add({
        name:"conclave-fixture-"+action,description:"Local deterministic test only",
        async execute({sessionID}){
          if(action==="stage"){offers.set(sessionID,await handoff.deliberate(sessionID,{task:"handoff-"+sessionID},new AbortController().signal));return}
          if(action==="confirm")approved.add(sessionID);
          const status=await offers.get(sessionID)?.apply(sessionID,new AbortController().signal);
          await ctx.session.update({sessionID,title:"test-status:"+status})
        }})})
    }}`)
  const routes=[]
  const fake=createServer(async(req,res)=>{
    try {
      assert.equal(req.url,"/v1/chat/completions")
      const chunks=[];let n=0;for await(const c of req){n+=c.length;assert.ok(n<=1024*1024);chunks.push(c)}
      const body=JSON.parse(Buffer.concat(chunks))
      const marker=body.messages.find(m=>m.role==="user"&&typeof m.content==="string"&&m.content.startsWith("FIXTURE_NEXT_"))?.content
      if(marker)routes.push([marker,body.model])
      const content="HANDOFF_FIXTURE_OK"
      if(!body.stream){res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({id:"fixture",created:1,
        model:body.model,object:"chat.completion",choices:[{index:0,message:{role:"assistant",content},finish_reason:"stop"}]}));return}
      const chunk=(delta,finish_reason)=>({id:"fixture",created:1,model:body.model,object:"chat.completion.chunk",choices:[{index:0,delta,finish_reason}]})
      res.writeHead(200,{"content-type":"text/event-stream"}).end([chunk({role:"assistant",content},null),chunk({},"stop")]
        .map(v=>"data: "+JSON.stringify(v)+"\n\n").join("")+"data: [DONE]\n\n")
    }catch{res.writeHead(400).end("invalid fixture")}
  })
  fake.listen(0,"127.0.0.1");await once(fake,"listening")
  t.after(async()=>{fake.closeAllConnections();await new Promise(r=>fake.close(r))})
  await writeFile(join(d,"opencode.json"),JSON.stringify({plugins:[p],model:"fixture/controller",providers:{fixture:{
    name:"Fixture",env:["FIXTURE_KEY"],package:"@opencode/ai/providers/openai-compatible",settings:{baseURL:`http://127.0.0.1:${fake.address().port}/v1`},
    models:{controller:{name:"Controller"},executor:{name:"Executor"}}}}}))
  const child=spawn(executable,["serve","--hostname","127.0.0.1","--port","0"],{cwd:d,env,stdio:["ignore","pipe","ignore"]})
  t.after(async()=>{if(child.exitCode===null && child.signalCode===null){const end=once(child,"exit");child.kill();await end}})
  const addr=await new Promise((ok,fail)=>{
    let line="";const timeout=setTimeout(()=>fail(Error("Local host did not start")),10000)
    child.once("error",()=>{clearTimeout(timeout);fail(Error("Child failed"))})
    child.stdout.on("data",b=>{
      line=(line+b).slice(-32000)
      const url=/server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(line)?.[1],pw=/server password (\S+)/.exec(line)?.[1]
      if(url&&pw){clearTimeout(timeout);env.OPENCODE_PASSWORD=pw;ok(url)}
    })
  })
  const api=async(op,sid,body)=>{
    const out=await cli("api",op,"--server",addr,...(sid?["--param","sessionID="+sid]:[]),...(body?["--data",JSON.stringify(body)]:[]))
    return out.trim()?JSON.parse(out).data:undefined
  }
  // Check the plugin actually loaded, not just that the binary started.
  for(let i=0;;i++){
    if((await cli("plugin","list","--server",addr)).includes("conclave-handoff-fixture"))break
    assert.ok(i<15,"Plugin did not load");await delay(100)
  }
  const permissions=[{action:"edit",resource:"*",effect:"deny"}]
  const init=async title=>{
    const r=await api("session.create",null,{title})
    await api("session.update",r.id,{permissions})
    await api("session.switchModel",r.id,{model:{providerID:"fixture",id:"controller"}})
    return r.id
  }
  const first=await init("eligible"),other=await init("denied")
  const state=sid=>api("session.get",sid)
  const command=(sid,action)=>api("session.command",sid,{name:"conclave-fixture-"+action,text:""})
  for(const sid of [first,other]){
    scoped.set(sid,"handoff-"+sid)
    await command(sid,"stage")
    assert.equal((await state(sid)).model.id,"controller")
  }
  assert.equal(scoped.size,0);assert.equal(new Set(receipts).size,2);assert.equal(f.requests.length,8)
  assert.equal(routes.length,0)
  await command(other,"deny");await command(first,"confirm")
  const a=await state(first),b=await state(other)
  assert.equal(a.title,"test-status:applied_next_turn");assert.equal(b.title,"test-status:denied")
  assert.equal(a.model.id,"executor");assert.equal(b.model.id,"controller")
  assert.deepEqual(a.permissions,permissions);assert.deepEqual(b.permissions,permissions)
  assert.equal(routes.length,0,"Handoff must never send a prompt")
  for(const [sid,marker] of [[first,"FIXTURE_NEXT_APPROVED"],[other,"FIXTURE_NEXT_DENIED"]]){
    const out=await cli("run","--server",addr,"--session",sid,"--format","json",marker)
    assert.match(out,/HANDOFF_FIXTURE_OK/)
  }
  assert.deepEqual(routes,[["FIXTURE_NEXT_APPROVED","executor"],["FIXTURE_NEXT_DENIED","controller"]])
})
