// T13: real .tgz, private isolated npm ci, unrelated cwd with spaces/Unicode,
// actual installed executable and a complete two-round simulated MCP call.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { once } from "node:events"
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { homedir, tmpdir } from "node:os"
import { delimiter, dirname, join, relative, sep } from "node:path"
import { promisify } from "node:util"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { listFiles, ROOT } from "./files.mjs"

const exec=promisify(execFile)
const readJson=async path=>JSON.parse(await readFile(path,"utf8"))
const writeJson=(path,data)=>writeFile(path,JSON.stringify(data,null,2)+"\n")
const temp=await mkdtemp(join(tmpdir(),"Conclave distribución ñ "))
const cwd=join(temp,"proyecto externo 演示"), consumer=join(temp,"instalación limpia"), out=join(temp,"archives")
let fixture,client
try {
  await Promise.all([cwd,consumer,out].map(dir=>mkdir(dir)))
  const pkg=await readJson(join(ROOT,"package.json")),lock=await readJson(join(ROOT,"package-lock.json"))
  const binName="conclave-mcp"
  assert.equal(pkg.private,true);assert.equal(pkg.bin[binName],"bin/conclave-mcp.mjs")
  const files=(await listFiles(ROOT,"src")).filter(f=>f.endsWith(".ts")).map(f=>f.replace(/^src\//,"dist/").replace(/\.ts$/,".js"))
  // Keep an independent shipping policy; config left in examples/dist, ignored
  // machine files, dev scripts/tests, historical files and tokens must NOT ship.
  const expected=["package.json","LICENSE","README.md",...files,pkg.bin[binName],"examples/conclave.json",
    "examples/providers-v2.json","examples/opencode-v1.json","examples/opencode-v2.json","examples/host-handoff/README.md"].sort()
  for(const f of pkg.files)assert.ok(!/[*?\[\]{}]/.test(f),"use exact file paths, not a directory or glob: "+f)
  assert.deepEqual([...new Set([...pkg.files,"package.json","LICENSE","README.md"])].sort(),expected)

  // npm run exports the npm CLI path. Never invoke npm.cmd or a shell with an
  // interpolated install path. Only the integrity-checked content cache is reused.
  const npm=process.env.npm_execpath
  assert.ok(npm,"run via npm run pack:check")
  const cache=process.env.npm_config_cache || (process.platform==="win32"?
    join(process.env.LOCALAPPDATA||join(homedir(),"AppData","Local"),"npm-cache"):join(homedir(),".npm"))
  const env={PATH:dirname(process.execPath),HOME:temp,USERPROFILE:temp,TMPDIR:temp,TMP:temp,TEMP:temp,
    npm_config_cache:cache,npm_config_offline:"true",npm_config_ignore_scripts:"true",npm_config_audit:"false",
    npm_config_fund:"false",npm_config_update_notifier:"false",
    npm_config_userconfig:join(temp,"user.npmrc"),npm_config_globalconfig:join(temp,"global.npmrc")}
  if(process.platform==="win32"){
    for(const key of ["SystemRoot","ComSpec","PATHEXT","LOCALAPPDATA"])if(process.env[key])env[key]=process.env[key]
  }
  await Promise.all([env.npm_config_userconfig,env.npm_config_globalconfig].map(p=>writeFile(p,"")))
  const run=async(dir,args)=>{
    try { return (await exec(process.execPath,[npm,...args],{cwd:dir,env,windowsHide:true,maxBuffer:2*1024*1024,timeout:90_000})).stdout }
    catch(e){throw Error("Offline npm "+args[0]+" failed: "+(e.stderr||e.message).slice(-2000))}
  }
  const pack=async(dry)=>{
    const [meta]=JSON.parse(await run(ROOT,["pack","--ignore-scripts","--json","--pack-destination",out,...(dry?["--dry-run"]:[])]))
    assert.equal(meta.name,pkg.name);assert.equal(meta.version,pkg.version)
    assert.deepEqual(meta.files.map(f=>f.path).sort(),expected,"unexpected/missing npm pack entry")
    return meta
  }
  await pack(true)
  const packed=await pack(false)
  assert.match(packed.filename,/^[\w.-]+\.tgz$/)
  const tar=join(out,packed.filename), body=await readFile(tar)
  assert.equal("sha512-"+createHash("sha512").update(body).digest("base64"),packed.integrity)

  // A regular consumer lock with this local .tgz in place of the source package.
  // Pin its entire runtime closure to the committed npm lock: no registry lookup,
  // inherited node_modules, dev compiler, or shared dependency-version guessing.
  const fromFile="file:"+relative(consumer,tar).split(sep).join("/")
  const consumerPkg={name:"isolated-conclave-consumer",version:"0.0.0",private:true,dependencies:{[pkg.name]:fromFile}}
  const packages={"":{name:consumerPkg.name,version:consumerPkg.version,dependencies:consumerPkg.dependencies}}
  for(const [name,info] of Object.entries(lock.packages)) if(name&&!info.dev) packages[name]=info
  packages["node_modules/"+pkg.name]={version:pkg.version,resolved:fromFile,integrity:packed.integrity,
    license:pkg.license,bin:pkg.bin,engines:pkg.engines,dependencies:pkg.dependencies}
  await writeJson(join(consumer,"package.json"),consumerPkg)
  await writeJson(join(consumer,"package-lock.json"),{name:consumerPkg.name,version:consumerPkg.version,lockfileVersion:3,requires:true,packages})
  await run(consumer,["ci","--offline","--omit=dev","--ignore-scripts","--no-audit","--no-fund"])
  const installed=join(consumer,"node_modules",pkg.name), installedPkg=await readJson(join(installed,"package.json"))
  assert.equal(installedPkg.private,true)
  await assert.rejects(access(join(installed,"src")));await assert.rejects(access(join(consumer,"node_modules","typescript")))
  const bin=join(installed,installedPkg.bin[binName]), shim=join(consumer,"node_modules",".bin",binName+(process.platform==="win32"?".cmd":""))
  await access(bin);await access(shim)

  let calls=0
  fixture=createServer(async(req,res)=>{
    try{
      assert.equal(req.url,"/v1/chat/completions");assert.equal(req.method,"POST")
      let json="";for await(const c of req)json+=c
      const {model,messages}=JSON.parse(json),data=JSON.parse(messages[1].content)
      assert.equal(data.task,"verify installed archive");assert.ok(["a","b"].includes(model));calls++
      const text=data.round===1?(model==="a"?"PROPOSE:portable archive":"PASS"):(model==="a"?"LEAD:checked":"SUPPORT:Alpha:checked")
      res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({choices:[{finish_reason:"stop",message:{role:"assistant",content:text}}]}))
    }catch{res.writeHead(400).end()}
  })
  fixture.listen(0,"127.0.0.1");await once(fixture,"listening")
  const endpoint="http://127.0.0.1:"+fixture.address().port+"/v1/chat/completions"
  const config=join(cwd,"configuración local.json")
  await writeJson(config,{configVersion:2,members:["a","b"].map((id,i)=>({id,model:id,name:i?"Beta":"Alpha",adapter:"openai-compatible",endpoint}))})
  client=new Client({name:"installed-private-archive",version:"1"})
  // Exercise the installed npm shim on both platforms. On Windows only one
  // literal command name reaches cmd.exe: no path or user text is interpolated.
  // Both the input cwd and the restricted executable search path are ours.
  const windows=process.platform==="win32"
  const transport=new StdioClientTransport({command:windows?join(env.SystemRoot,"System32","cmd.exe"):shim,
    args:windows?["/d","/q","/c","conclave-mcp.cmd"]:[],cwd,
    env:{...env,PATH:[dirname(shim),dirname(process.execPath)].join(delimiter),CONCLAVE_CONFIG:config},stderr:"pipe"})
  transport.stderr.resume()
  await client.connect(transport)
  const names=(await client.listTools()).tools.map(t=>t.name).sort()
  assert.deepEqual(names,["deliberate","deliberate_v2"])
  const reply=await client.callTool({name:"deliberate_v2",arguments:{task:"verify installed archive"}})
  assert.notEqual(reply.isError,true)
  const r=reply.structuredContent
  assert.deepEqual(JSON.parse(reply.content[0].text),r)
  assert.deepEqual([r.decision,r.recommendation.participantId,r.recommendation.proposal,r.budget.calls,calls],
    ["consensus","a","portable archive",4,4])
  console.log(`Private package verified: ${expected.length} exact entries, ${body.length} bytes, locked offline install; ${calls} loopback calls from unrelated Unicode cwd. No publication.`)
}finally{
  if(client)await client.close()
  if(fixture?.listening){const closed=once(fixture,"close");fixture.close();fixture.closeAllConnections();await closed}
  await rm(temp,{recursive:true,force:true})
}
