import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import test from "node:test"

const script=fileURLToPath(new URL("../scripts/live-check.mjs",import.meta.url)), run=promisify(execFile)

test("T16: the check with the operator's models never starts without an explicit flag, and reports what failed",async t=>{
  let calls=0, down=false
  const provider=createServer(async(req,res)=>{
    calls++
    let body="";for await(const c of req)body+=c
    const {model,messages}=JSON.parse(body), {round}=JSON.parse(messages[1].content)
    if(down&&model==="b"){res.writeHead(404).end();return}
    const content=round===1?"PROPOSE:plan "+model:model==="a"?"LEAD:complete":"SUPPORT:A:simpler"
    res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({choices:[{message:{content},finish_reason:"stop"}],usage:{prompt_tokens:5,completion_tokens:5}}))
  })
  provider.listen(0,"127.0.0.1");await once(provider,"listening")
  const dir=await mkdtemp(join(tmpdir(),"conclave-live-")), path=join(dir,"team.json")
  t.after(async()=>{provider.close();provider.closeAllConnections();await rm(dir,{recursive:true,force:true})})
  await writeFile(path,JSON.stringify({configVersion:2,rounds:2,members:["a","b"].map(id=>({id,name:id.toUpperCase(),model:id,adapter:"openai-compatible",
    endpoint:`http://127.0.0.1:${provider.address().port}/v1/chat/completions`}))}))
  const env={PATH:dirname(process.execPath),HOME:dir,USERPROFILE:dir,TMPDIR:dir,TEMP:dir,CONCLAVE_CONFIG:path}
  if(process.env.SystemRoot)env.SystemRoot=process.env.SystemRoot
  const go=(...args)=>run(process.execPath,[script,...args],{env,timeout:20_000,windowsHide:true})
  await assert.rejects(go(),e=>e.code===2&&/--spend/.test(e.stderr))
  await assert.rejects(run(process.execPath,[script,"--spend"],{env:{...env,CONCLAVE_CONFIG:""}}),{code:2})
  assert.equal(calls,0)
  const {stdout}=await go("--spend")
  assert.match(stdout,/^OK: coverage complete, decision consensus[^]+4 calls, \d+ s, 40 tokens reported by 4 replies[^]+plan a\n$/)
  assert.equal(calls,4)
  down=true
  await assert.rejects(go("--spend"),e=>e.code===1&&/INCOMPLETE: coverage partial, decision best_effort/.test(e.stdout)&&/- b, debate round 1: PROVIDER_HTTP \(HTTP 404\)/.test(e.stdout))
})
