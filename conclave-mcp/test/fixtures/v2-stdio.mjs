// A real SDK client talks stdio to the public entry point; only the HTTP models
// are synthetic. Nothing is inherited from provider-specific environment variables.
import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv"
import { coordinated, confirm } from "./ballots.mjs"

export const LEGACY = "deliberate", V2 = "deliberate_v2"
const names = ["Alpha","Beta","Gamma","Delta"]
const teamScripts = coordinated(confirm)
const entry = fileURLToPath(new URL("../../src/server.ts",import.meta.url))
export async function within(wait, label, ms=5000) {
  let timer
  try { return await Promise.race([wait, new Promise((_,reject) => {
    timer=setTimeout(()=>reject(new Error("Fixture timeout: "+label)),ms)
  })]) } finally { clearTimeout(timer) }
}

export async function fixture(t, {n=2, policy={}}={}) {
  const dir=await mkdtemp(join(tmpdir(),"conclave-v2-stdio-"))
  let hold=null, stderr=""
  const requests=[]
  const provider=createServer(async(req,res)=>{
    try {
      let text=""
      for await(const chunk of req) text+=chunk
      const data=JSON.parse(text), fields=JSON.parse(data.messages[1].content)
      const i=Number(data.model.slice(1)), kind=fields.task
      requests.push({actor:data.model,task:kind,phase:fields.phase||"debate",round:fields.round})
      if(kind==="hold") {
        const h=hold
        h.calls++
        if(h.calls===n) h.started.resolve()
        res.once("close",()=>{ if(++h.closed===n) h.ended.resolve() })
        return
      }
      if(kind==="stall-late" && fields.round===2) return // until the deadline closes it
      if(kind==="outage" || (kind==="partial-best" && i===1) || (kind==="partial-quorum" && i===2)) {
        res.writeHead(503).end("synthetic-private-provider-diagnostic"); return
      }
      let content
      if(kind==="teams") content=teamScripts[i][1](fields)
      else if(kind==="invalid-signals" || (kind==="mixed-signals" && i===1)) content="Narrative without a valid Conclave directive."
      else if(kind==="pass" || kind==="mixed-signals" || fields.phase==="formation") content="PASS"
      else if(fields.round===1) content=i===0?"PROPOSE:retain the verified plan":"PASS"
      else content=i===0?"LEAD:retain evidence":"SUPPORT:Alpha:fixture agreement"
      if(kind==="padded") content="\u0001".repeat(6000)+"\n"+content
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({
        choices:[{message:{role:"assistant",content},finish_reason:"stop"}],usage:{prompt_tokens:6,completion_tokens:2},
      }))
    }catch{res.destroy()}
  })
  provider.listen(0,"127.0.0.1")
  await once(provider,"listening")
  const endpoint=`http://127.0.0.1:${provider.address().port}/v1/chat/completions`
  const members=Array.from({length:n},(_,i)=>({id:"p"+i,name:names[i],model:"p"+i,endpoint,adapter:"openai-compatible"}))
  const path=join(dir,"config.json")
  const setPolicy=p=>writeFile(path,JSON.stringify({configVersion:2,rounds:2,members,policy:p}))
  const client=new Client({name:"strict-conclave-v2-fixture",version:"1"})
  t.after(async()=>{
    try { await client.close() }
    finally {
      const done=once(provider,"close");provider.close();provider.closeAllConnections();await done
      await rm(dir,{recursive:true,force:true})
    }
  })
  await setPolicy(policy)
  const transport=new StdioClientTransport({command:process.execPath,args:[entry],cwd:dir,stderr:"pipe",
    env:{PATH:dirname(process.execPath),HOME:dir,USERPROFILE:dir,TMPDIR:dir,TEMP:dir,CONCLAVE_CONFIG:path}})
  transport.stderr.on("data",s=>{stderr=(stderr+s).slice(-8192)})
  await client.connect(transport)
  const {tools}=await client.listTools()
  const v2=tools.find(tool=>tool.name===V2)
  assert.ok(v2?.outputSchema,"v2 must advertise an output schema in tools/list")
  const validate=new AjvJsonSchemaValidator().getValidator(v2.outputSchema)
  const call=(name,task,extra={},opts={})=>client.callTool({name,arguments:{task,...extra}},undefined,{timeout:7000,...opts})
  let rawSeq=0
  // Bypass callTool and its result schema entirely, still on the negotiated
  // stdio connection. Preserve SDK routing of unrelated responses/notifications.
  async function rawCall(name,args) {
    const id="raw-fixture-"+(++rawSeq), output=Promise.withResolvers(), delegate=transport.onmessage
    transport.onmessage=(msg,...rest)=>{
      if(msg.id===id) output.resolve(msg)
      else delegate?.(msg,...rest)
    }
    try {
      await transport.send({jsonrpc:"2.0",id,method:"tools/call",params:{name,arguments:args}})
      return await within(output.promise,"raw tools/call")
    } finally { transport.onmessage=delegate }
  }
  return {tools,validate,call,rawCall,requests,setPolicy,stderr:()=>stderr,
    armHold() {
      hold={calls:0,closed:0,started:Promise.withResolvers(),ended:Promise.withResolvers()}
      return {started:hold.started.promise,ended:hold.ended.promise}
    },
  }
}
