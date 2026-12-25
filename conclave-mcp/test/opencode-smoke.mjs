import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { createServer } from "node:http"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve, win32 } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { stripVTControlCharacters } from "node:util"

const contracts = ["deliberate", "deliberate_v2"]
const record = v => v !== null && typeof v === "object" && !Array.isArray(v)
const plan = (contract, actor) => actor === "alpha" ? `write the deterministic ${contract} fixture` : `document the ${contract} fixture`

export function hostMajor(version) {
  const match = /^(?:opencode\s+)?v?([12])\.\d+\.\d+(?:[-+][\w.+-]+)?$/i.exec(version.trim())
  if (!match) throw Error("Unsupported OpenCode version; not treating it as a v1 handshake.")
  return Number(match[1])
}

// Compare the server name and its adjacent status on one row. OpenCode v1
// colors the status even with piped stdout; ANSI SGR bytes are not word breaks.
export function conclaveConnected(listing) {
  return stripVTControlCharacters(listing).split(/\r?\n/).some(line =>
    /(?:^|[ \t])conclave[ \t]+connected(?:$|[ \t])/.test(line))
}

function oneText(blocks) {
  assert.ok(Array.isArray(blocks) && blocks.length === 1 && blocks[0]?.type === "text" &&
    typeof blocks[0].text === "string", "Expected a single host text block")
  return blocks[0].text
}
// Accept known transport projections only. Do not search prose, task messages,
// past tool calls, the transcript, or arbitrary nested objects for a success key.
export function hostProjection(content) {
  if (Array.isArray(content)) content = oneText(content)
  if (typeof content === "string") content = JSON.parse(content)
  assert.ok(record(content), "Expected a JSON object in the matching tool response")
  assert.notEqual(content.isError,true)
  if (Object.hasOwn(content,"structuredContent") || Object.hasOwn(content,"content")) {
    const text = Object.hasOwn(content,"content") ? JSON.parse(oneText(content.content)) : undefined
    const structured = content.structuredContent
    if (structured !== undefined) assert.ok(record(structured))
    if (text !== undefined && structured !== undefined) assert.deepEqual(text, structured, "MCP text and structured projections differ")
    return {value: structured ?? text, view: structured === undefined ? "text block" : text === undefined ? "structured" : "matching text+structured"}
  }
  return {value: content, view: "host JSON"}
}

export function verifyFixture(replies, callId, contract) {
  assert.ok(contracts.includes(contract))
  const matching = replies.filter(m => m.role === "tool" && m.tool_call_id === callId)
  assert.equal(matching.length, 1, "Expected exactly one result for this controller tool call")
  const {value, view} = hostProjection(matching[0].content)
  assert.equal(value.converged, true)
  const proposal = plan(contract,"alpha")
  if (contract === "deliberate") {
    assert.deepEqual(Object.keys(value).sort(), ["converged","mode","recommended","rounds","subteams","transcript"])
    assert.deepEqual([value.mode,value.recommended,value.rounds,value.subteams], ["debate","Alpha",2,[]])
    // Legacy has no structured proposal field. Verify the actual attributed
    // proposal and both ratifications rather than claiming v2 fields exist.
    const lines = value.transcript.split("\n").filter(Boolean)
    assert.deepEqual(lines, [`[Alpha]: PROPOSE:${proposal}`,`[Beta]: PROPOSE:${plan(contract,"beta")}`,
      "[Alpha]: LEAD:tested","[Beta]: SUPPORT:Alpha:evidence"])
  } else {
    assert.deepEqual([value.schemaVersion,value.requestedMode,value.effectiveMode,value.coverage,value.decision,value.stopReason],
      [2,"debate","debate","complete","consensus","quorum"])
    assert.ok(typeof value.requestId==="string" && value.requestId.length>0)
    const r=value.recommendation
    assert.deepEqual([r?.participantId,r?.displayName,r?.proposalId,r?.proposal,r?.confidence],["alpha","Alpha","alpha:1:1",proposal,"quorum"])
    assert.equal(value.rounds.run,2)
    assert.equal(value.budget.calls,4)
    assert.equal(value.error,null)
    assert.deepEqual(value.failures,[])
    const final=value.ballots.at(-1)
    assert.deepEqual([final.phase,final.round,final.quorum,final.eligible],["debate",2,2,["alpha","beta"]])
    assert.deepEqual(final.votes,[
      {actorId:"alpha",kind:"own",proposalId:"alpha:1:1",reason:"tested"},
      {actorId:"beta",kind:"external",proposalId:"alpha:1:1",reason:"evidence"},
    ])
  }
  return view
}

// The synthetic prompt is supplied on argv; stdin is intentionally empty.
// In v2.6.7 commands/run.rs:201–228, the readiness grace is Unix-specific:
// non-Unix reads piped stdin to EOF. Leaving execFile's pipe open blocks run
// before the controller sees the prompt. Do not work around this by increasing the deadline.
export function execWithEof(executable,args,opts) {
  return new Promise((resolve,reject)=>{
    const child=execFile(executable,args,{...opts,windowsHide:true},(err,stdout,stderr)=>{
      if(err){err.stdout=stdout;err.stderr=stderr;reject(err)}
      else resolve({stdout,stderr})
    })
    child.stdin?.end()
  })
}

export function safeFailure(err) {
  const known=["text","error","tool_use","step_start","step_finish","message","session","reasoning"]
  const events=new Set()
  for(const line of String(err.stdout??"").split(/\r?\n/)){
    if(!line.trim())continue
    try{const type=JSON.parse(line).type;events.add(known.includes(type)?type:"other")}
    catch{events.add("non-json")}
  }
  const cause=err.code==="ERR_CHILD_PROCESS_STDIO_MAXBUFFER"?"output_limit":err.killed?"timeout":
    typeof err.code==="number"?"exit_"+err.code:err.code==="ENOENT"?"not_found":"child_failed"
  return {cause,signal:["SIGTERM","SIGKILL","SIGINT","SIGABRT"].includes(err.signal)?err.signal:null,
    stdoutEvents:[...events],stderrBytes:Buffer.byteLength(String(err.stderr??""))}
}

function fixtureState(contract) {
  return {contract,task:`Independent synthetic ${contract} compatibility fixture.`,callId:`call_smoke_${contract}`,
    alpha:0,beta:0,controller:0,invocations:0,observed:false,view:"",error:null}
}

function reply(data, res, state) {
  const id="chatcmpl-fixture", created=1
  if (data.model === "alpha" || data.model === "beta") {
    const actor=data.model, count=++state[actor]
    assert.ok(count<=2, "Unexpected extra model call")
    assert.deepEqual(data.messages.map(m=>m.role),["system","user"])
    assert.equal(JSON.parse(data.messages[1].content).task,state.task)
    assert.equal(data.tools,undefined)
    const content=count===1 ? "PROPOSE:"+plan(state.contract,actor) : actor==="alpha" ? "LEAD:tested" : "SUPPORT:Alpha:evidence"
    res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify({
      id,created,object:"chat.completion",model:actor,choices:[{index:0,message:{role:"assistant",content},finish_reason:"stop"}],
    }))
    return
  }
  assert.equal(data.model,"controller")
  state.controller++
  const tool=data.tools?.find(t=>t.function?.name==="execute")
  let delta, finish="stop"
  if (state.invocations === 0 && tool) {
    state.invocations++
    finish="tool_calls"
    const code=`return await tools.conclave.${state.contract}(${JSON.stringify({task:state.task})});`
    delta={role:"assistant",tool_calls:[{index:0,id:state.callId,type:"function",function:{name:"execute",arguments:JSON.stringify({code})}}]}
  } else if (data.messages.some(m=>m.role==="tool" && m.tool_call_id===state.callId)) {
    state.view=verifyFixture(data.messages,state.callId,state.contract)
    state.observed=true
    delta={role:"assistant",content:"CONCLAVE_SMOKE_EXACT_OK"}
  } else {
    // Host may make unrelated calls for titles, etc.; never count them as evidence.
    delta={role:"assistant",content:"Synthetic controller"}
  }
  const chunk=(d,f)=>({id,created,model:"controller",object:"chat.completion.chunk",choices:[{index:0,delta:d,finish_reason:f}]})
  res.writeHead(200,{"Content-Type":"text/event-stream"}).end(
    [chunk(delta,null),chunk({},finish)].map(c=>"data: "+JSON.stringify(c)+"\n\n").join("")+"data: [DONE]\n\n")
}

async function smoke(executable,selection) {
  assert.ok(selection==="both" || contracts.includes(selection), "Use both, deliberate or deliberate_v2")
  const cwd=await mkdtemp(join(tmpdir(),"conclave-opencode-"))
  // Never supply operator API/CI tokens, NODE_OPTIONS, user profiles or a real project to the host.
  const env={PATH:process.env.PATH,HOME:cwd,USERPROFILE:cwd,TMPDIR:cwd,TMP:cwd,TEMP:cwd,
    XDG_CONFIG_HOME:join(cwd,"cfg"),XDG_DATA_HOME:join(cwd,"data"),XDG_STATE_HOME:join(cwd,"state"),XDG_CACHE_HOME:join(cwd,"cache"),
    OPENCODE_DISABLE_AUTOUPDATE:"true",OPENCODE_DISABLE_MODELS_FETCH:"true",CONCLAVE_TEST_KEY:"synthetic-fixture-only",
    OPENCODE_PERMISSION:JSON.stringify({"*":"deny","conclave*":"allow",execute:"allow"})}
  if(process.platform==="win32"){
    for(const k of ["SystemRoot","WINDIR","ComSpec","PATHEXT"])if(process.env[k])env[k]=process.env[k]
    const root=win32.parse(cwd).root
    Object.assign(env,{APPDATA:join(cwd,"AppData","Roaming"),LOCALAPPDATA:join(cwd,"AppData","Local"),
      HOMEDRIVE:root.slice(0,-1),HOMEPATH:cwd.slice(root.length-1)})
  }
  const endpoint=relative=>fileURLToPath(new URL(relative,import.meta.url))
  let host,fake,state,stage="version"
  const counts=()=>({controller:state?.controller??0,invocations:state?.invocations??0,alpha:state?.alpha??0,beta:state?.beta??0,
    verified:state?.observed??false})
  const cli=async(...args)=>{
    const start=performance.now()
    try{return await execWithEof(executable,args,{cwd,env,timeout:35000,maxBuffer:2000000})}
    catch(e){
      // Never print a raw host line, prompt, password, URL, stdout/stderr or filesystem path.
      throw Error("OpenCode smoke: "+JSON.stringify({stage,...counts(),elapsedMs:Math.round(performance.now()-start),...safeFailure(e)}))
    }
  }
  try {
    if(process.platform==="win32")await Promise.all([env.APPDATA,env.LOCALAPPDATA].map(p=>mkdir(p,{recursive:true})))
    const version=(await cli("--version")).stdout.trim(),major=hostMajor(version)
    if(major===2){
      fake=createServer(async(req,res)=>{
        try{
          if(req.method!=="POST" || req.url!=="/v1/chat/completions"){res.writeHead(404).end();return}
          const chunks=[];let length=0
          for await(const c of req){length+=c.length;assert.ok(length<=1024*1024);chunks.push(c)}
          assert.ok(state,"Controller invoked before an explicit fixture")
          reply(JSON.parse(Buffer.concat(chunks)),res,state)
        }catch(e){if(state)state.error??=e;res.writeHead(400).end("Invalid synthetic request")}
      })
      await new Promise((ok,fail)=>fake.once("error",fail).listen(0,"127.0.0.1",ok))
    }
    const base=major===2?`http://127.0.0.1:${fake.address().port}/v1`:"http://127.0.0.1:1/v1"
    const config=JSON.parse(await readFile(endpoint(`../examples/opencode-v${major}.json`),"utf8"))
    const local=major===2?config.mcp.servers.conclave:config.mcp.conclave
    if(major===2){
      local.codemode=true
      config.providers={fixture:{name:"Fixture",env:["CONCLAVE_TEST_KEY"],package:"@opencode/ai/providers/openai-compatible",
        settings:{baseURL:base},models:{controller:{name:"Controller",tool_call:true}}}}
    }
    local.command=[process.execPath,endpoint("../src/server.ts")]
    local.environment.CONCLAVE_CONFIG=join(cwd,"team.json")
    delete config.$schema
    await mkdir(env.XDG_CONFIG_HOME,{recursive:true})
    await writeFile(join(cwd,"opencode.json"),JSON.stringify(config))
    await writeFile(local.environment.CONCLAVE_CONFIG,JSON.stringify({members:["alpha","beta"].map(model=>({
      id:model,name:model==="alpha"?"Alpha":"Beta",model,endpoint:base+"/chat/completions"}))}))
    if(major===1){
      stage="v1-mcp-list"
      assert.ok(conclaveConnected((await cli("mcp","list")).stdout),"Conclave MCP is not connected")
      console.log(version+": MCP connection verified only (no host debate).")
      return
    }
    stage="serve"
    host=spawn(executable,["serve","--hostname","127.0.0.1","--port","0"],{cwd,env,stdio:["ignore","pipe","ignore"]})
    const address=await new Promise((ok,fail)=>{
      let output=""
      const timer=setTimeout(()=>fail(Error("OpenCode did not start")),10000)
      host.once("error",()=>{clearTimeout(timer);fail(Error("OpenCode could not start"))})
      host.once("exit",()=>{clearTimeout(timer);fail(Error("OpenCode exited before startup"))})
      host.stdout.on("data",d=>{
        // Password is an ephemeral fixture detail. Never log it or propagate it outside this run.
        output=(output+d).slice(-32768)
        const url=/server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1]
        const key=/server password (\S+)/.exec(output)?.[1]
        if(url&&key){clearTimeout(timer);env.OPENCODE_PASSWORD=key;ok(url)}
      })
    })
    stage="v2-mcp-list"
    let listing=""
    for(let i=0;i<15;i++){
      listing=(await cli("mcp","list","--server",address)).stdout
      if(conclaveConnected(listing))break
      await new Promise(ok=>setTimeout(ok,300))
    }
    assert.ok(conclaveConnected(listing),"Conclave MCP is not connected")
    for(const contract of selection==="both"?contracts:[selection]){
      stage="host-run:"+contract
      state=fixtureState(contract)
      let result
      try{result=await cli("run","--server",address,"--model","fixture/controller","--format","json",state.task)}
      finally{if(state.error)throw Error("OpenCode loopback fixture rejected data: "+JSON.stringify({stage,...counts()}))}
      assert.deepEqual([state.invocations,state.alpha,state.beta,state.observed],[1,2,2,true],contract+" must return one result after two calls to each fixture model")
      assert.match(result.stdout,/CONCLAVE_SMOKE_EXACT_OK/)
      console.log(`${version}: ${contract}: 1 invocation; alpha=2, beta=2; controller received Alpha's exact proposal and consensus (${state.view}).`)
    }
  }finally{
    if(host && host.exitCode===null && host.signalCode===null){
      const exited=new Promise(done=>host.once("exit",done))
      host.kill();await exited
    }
    if(fake?.listening){fake.closeAllConnections();await new Promise(done=>fake.close(done))}
    await rm(cwd,{recursive:true,force:true})
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  if(!process.argv[2])throw Error("Pass an explicit installed OpenCode executable.")
  await smoke(resolve(process.argv[2]),process.argv[3]??"both")
}
