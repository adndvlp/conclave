import assert from "node:assert/strict"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { CONFIG_BYTES, loadConfig, parseConfig } from "../src/config.ts"
import { allowedAddress, destination } from "../src/adapters/endpoint.ts"
import { createParticipant } from "../src/adapters/openai-compatible.ts"
import { parseSecretOrigins } from "../src/adapters/secret-origins.ts"
import { Fault } from "../src/policy.ts"

const endpoint = "https://provider.example/v1/chat/completions"
const legacy = () => ({members:["a","b"].map(id => ({id, name:id.toUpperCase(), model:id, endpoint}))})
const version2 = () => ({configVersion:2, members:legacy().members.map(m => ({...m,adapter:"openai-compatible"}))})
const invalid = e => e instanceof Fault && e.code === "INVALID_CONFIG" && e.message === "INVALID_CONFIG"

test("config: only unversioned documents migrate in memory; unknown legacy names/values never reach diagnostics", () => {
  const input = legacy()
  input.unknownTop = "secret-marker"
  input.members[0].unknownMember = "secret-marker"
  const c = parseConfig(input)
  assert.deepEqual(c.warnings, ["LEGACY_UNKNOWN_FIELDS"])
  assert.equal(c.members[0].legacy,true)
  assert.equal(c.members[0].adapter,"openai-compatible")
  assert.equal(c.rounds,3)
  assert.equal(c.maxGlobalRounds,2)
  assert.deepEqual(c.policy,{})
  assert.ok(!JSON.stringify(c).includes("secret-marker"))
  assert.equal(input.members[0].unknownMember,"secret-marker")
  for (const change of [o=>o.unknown=1,o=>o.members[0].unknown=1,o=>o.members[0].apiKeyEnv="OPENAI_API_KEY",
    o=>o.configVersion=1,o=>o.configVersion=3,o=>o.members[1].id="a",o=>o.members[0].adapter="unimplemented",
    o=>o.members[0].secretRef="GITHUB_TOKEN",o=>o.members[0].secretRef="PATH",o=>o.members[0].secretRef="CONCLAVE_CONFIG",
    o=>o.policy={parallel:9},o=>o.policy={maxCalls:73},o=>o.policy={reservedTokens:4_718_593},o=>o.policy={deadlineMs:900_001},
    o=>o.policy={providerTimeoutMs:600_001},o=>o.members[0].maxOutputTokens=1023,o=>o.members[0].maxOutputTokens=65_537,
    o=>Object.assign(o.members[0],{contextTokens:4096,maxOutputTokens:4096}),o=>o.policy={retries:2},o=>o.policy={typo:1},o=>o.members[0].apiKey="secret-marker"]) {
    const v = version2(); change(v); assert.throws(()=>parseConfig(v),invalid)
  }
  const raw = legacy(); raw.members[0].apiKey="secret-marker"
  assert.throws(()=>parseConfig(raw),invalid)
})

test("config: duplicate display names are qualified, references are scoped, caps and descriptors reach participant", () => {
  const data = version2()
  data.members[1].name="a"
  Object.assign(data.members[0],{secretRef:"CONCLAVE_KEY_A",contextTokens:16384,capabilities:{reasoning:true}})
  const m=parseConfig(data).members
  assert.deepEqual(m.map(x=>x.name),["A (a)","a (b)"])
  const lookups=[]
  const trust=parseSecretOrigins(JSON.stringify({CONCLAVE_KEY_A:"https://provider.example"}))
  const p=createParticipant(m[0],n=>{ lookups.push(n);return "synthetic-key" },trust)
  createParticipant(m[1],()=>assert.fail("no unspecified secret lookup"))
  assert.deepEqual(lookups,["CONCLAVE_KEY_A"])
  assert.equal(p.model.limit.context,16384)
  assert.deepEqual(p.model.capabilities,{reasoning:true})
  assert.throws(()=>createParticipant(m[0],()=>undefined,trust),invalid)
  assert.throws(()=>createParticipant(m[0],()=>"synthetic\r\nheader",trust),invalid)
})

test("config: one reply cap per member covers reasoning; declared window and legacy endpoints bound the default", () => {
  const cap=extra=>{
    const data=version2();Object.assign(data.members[0],extra)
    return createParticipant(parseConfig(data).members[0],()=>undefined).model.limit.output
  }
  assert.deepEqual([{},{capabilities:{reasoning:true}},{capabilities:{reasoning:true},contextTokens:16_000},{contextTokens:6_000},
    {maxOutputTokens:32_000},{contextTokens:40_000,maxOutputTokens:32_000}].map(cap),[8_192,16_384,8_000,3_000,32_000,32_000])
  const old=legacy();old.members[1].maxOutputTokens=9_000
  const c=parseConfig(old)
  assert.deepEqual(c.warnings,[])
  assert.deepEqual(c.members.map(m=>createParticipant(m,()=>undefined).model.limit.output),[4_096,9_000])
})

test("config: OpenAI's own endpoint gets the token parameter its reasoning models require; explicit choice wins", () => {
  const parameter=(endpoint,extra)=>{
    const data=version2();Object.assign(data.members[0],{endpoint,...extra})
    return parseConfig(data).members[0].tokenParameter
  }
  assert.equal(parameter("https://api.openai.com/v1/chat/completions"),"max_completion_tokens")
  assert.equal(parameter("https://api.openai.com/v1/chat/completions",{tokenParameter:"max_tokens"}),"max_tokens")
  assert.equal(parameter("https://api.deepseek.com/chat/completions"),"max_tokens")
})

test("secrets: grant verified before any secret lookup, exact normalized origins only, no customer override of vendor bindings", () => {
  const m=parseConfig(version2()).members[0], seen=[]
  const lookup=name=>{seen.push(name);return "synthetic-secret-marker"}
  const trust=parseSecretOrigins('{"CONCLAVE_KEY_A":["https://proxy.example:443","http://127.0.0.1:3456"]}')
  const member={...m,secretRef:"CONCLAVE_KEY_A"}
  for(const endpoint of ["https://proxy.example.evil.invalid/v1","https://proxy.example:8443/v1","http://127.0.0.1:3457/v1"]) {
    assert.throws(()=>createParticipant({...member,endpoint},lookup,trust),invalid)
  }
  for(const name of ["OPENAI_API_KEY","ANTHROPIC_API_KEY","GEMINI_API_KEY","GITHUB_TOKEN","CONCLAVE_KEY_B"]) {
    assert.throws(()=>createParticipant({...m,secretRef:name},lookup,trust),invalid)
  }
  assert.throws(()=>createParticipant(member,lookup),invalid)
  assert.equal(seen.length,0)
  for(const [name,host] of [["OPENAI_API_KEY","api.openai.com"],["ANTHROPIC_API_KEY","api.anthropic.com"],["GEMINI_API_KEY","generativelanguage.googleapis.com"]]) {
    createParticipant({...m,secretRef:name,endpoint:"https://"+host+"/fixture"},lookup)
  }
  createParticipant({...member,endpoint:"https://proxy.example/v1"},lookup,trust)
  assert.deepEqual(seen,["OPENAI_API_KEY","ANTHROPIC_API_KEY","GEMINI_API_KEY","CONCLAVE_KEY_A"])
  for(const val of ["", "[]", "{}", "X".repeat(17000),
    JSON.stringify({OPENAI_API_KEY:"https://proxy.example"}),JSON.stringify({CONCLAVE_KEY_A:["https://proxy.example/path"]}),
    JSON.stringify({CONCLAVE_KEY_A:"https://*.example"}),JSON.stringify({CONCLAVE_KEY_A:"https://foo@proxy.example"}),
    JSON.stringify({CONCLAVE_KEY_A:"http://10.0.0.3"}),JSON.stringify({CONCLAVE_KEY_A:[]})]) {
    if(val==="{}") assert.equal(parseSecretOrigins(val).size,0)
    else assert.throws(()=>parseSecretOrigins(val),invalid)
  }
})

test("config: actual file capped in bytes, invalid UTF-8/files/versions redacted, snapshot reloaded", async t => {
  const dir=await mkdtemp(join(tmpdir(),"Conclave ñ "))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const path=join(dir,"config.json"), signal=new AbortController().signal, good=JSON.stringify(version2())
  await writeFile(path,good.padEnd(CONFIG_BYTES," "))
  const first=await loadConfig(path,signal)
  assert.equal(first.members.length,2)
  const changed=version2(); changed.rounds=4
  await writeFile(path,JSON.stringify(changed))
  assert.equal((await loadConfig(path,signal)).rounds,4)
  assert.equal(first.rounds,3)
  for (const body of [good.padEnd(CONFIG_BYTES+1," "), Buffer.concat([Buffer.from(good),Buffer.from([0xff])]),
    "x".repeat(10), JSON.stringify({...version2(),unknown:"secret-marker"})]) {
    await writeFile(path,body)
    await assert.rejects(loadConfig(path,signal),invalid)
  }
  for (const badPath of [undefined,"config.json",dir,join(dir,"missing")]) await assert.rejects(loadConfig(badPath,signal),invalid)
  await assert.rejects(loadConfig(path,AbortSignal.abort(new Error("secret-marker"))),e=>e.code==="CANCELLED"&&!e.message.includes("secret-marker"))
})

test("config and connection: remote HTTPS only, private opt-in, metadata never; validate actual DNS result", () => {
  for (const url of ["http://provider.example/x","http://10.1.2.3/x","https://user:pass@provider.example/v1",
    "https://@provider.example/x","https://provider.example/x?","https://provider.example/x#x","file:///tmp/config",
    "https://169.254.169.254/x","https://metadata.google.internal./v1","https://100.100.100.200/x",
    "https://[fd00:ec2::254]/x","https://[::ffff:7f00:1]/x","https://0.0.0.0/x"]) assert.throws(()=>destination(url,true),invalid)
  assert.throws(()=>destination("https://10.1.2.3/x"),invalid)
  assert.doesNotThrow(()=>destination("https://10.1.2.3/x",true))
  assert.doesNotThrow(()=>destination("http://[::1]/v1"))
  const explicit=version2();explicit.members[0].endpoint="http://127.0.0.1/v1"
  assert.deepEqual(parseConfig(explicit).warnings,["LOCAL_OR_PRIVATE_ENDPOINT"])
  const external=destination(endpoint), privateOK=destination(endpoint,true), local=destination("http://localhost:1/v1")
  assert.equal(allowedAddress("93.184.216.34",external),true)
  assert.equal(allowedAddress("2606:4700:4700::1111",external),true)
  for (const ip of ["127.0.0.1","::1","192.168.1.1","fd00::1"]) assert.equal(allowedAddress(ip,external),false)
  assert.equal(allowedAddress("10.0.0.1",privateOK),true)
  for (const ip of ["169.254.169.254","fd00:ec2::254","100.100.100.200","168.63.129.16","fe80::1","64:ff9b::a9fe:a9fe"]) assert.equal(allowedAddress(ip,privateOK),false)
  assert.equal(allowedAddress("93.184.216.34",local),false)
  assert.equal(allowedAddress("127.0.0.1",local),true)
})
