// Exercises the public stdio entrypoint, including client-driven cancellation
// and real stdin EOF. The participant fixture binds only to loopback.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { createInterface } from "node:readline"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"

const entry = fileURLToPath(new URL("../src/server.ts", import.meta.url))
function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
async function bounded(promise, label, ms = 5000) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Fixture timed out: " + label)), ms)
    })])
  } finally { clearTimeout(timer) }
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "conclave-lifecycle-"))
  const path = join(dir, "team.json")
  const arrived = deferred(), departed = deferred()
  const calls = new Map()
  let hold = false, holding = 0, heldCalls = 0, padded = false
  const provider = createServer(async (req, res) => {
    try {
      let body = ""
      for await (const chunk of req) body += chunk
      const { model } = JSON.parse(body)
      if (hold) {
        heldCalls++
        holding++
        res.once("close", () => { if (--holding === 0 && heldCalls >= 2) departed.resolve() })
        if (heldCalls === 2) arrived.resolve()
        return // Stall until the provider adapter closes this HTTP request.
      }
      const key = JSON.stringify([req.url, model])
      const count = (calls.get(key) ?? 0) + 1
      calls.set(key, count)
      const signal = count === 1 ? "PROPOSE:fixture" : model === "a" ? "LEAD:confirm" : "SUPPORT:Alpha:yes"
      const content = padded ? "\u0001".repeat(6000) + "\n" + signal : signal
      res.setHeader("content-type", "application/json")
      res.end(JSON.stringify({ choices: [{ message: { content }, finish_reason:"stop" }] }))
    } catch { res.destroy() }
  })
  provider.listen(0, "127.0.0.1")
  await once(provider, "listening")
  const endpoint = `http://127.0.0.1:${provider.address().port}/v1/chat/completions`
  const config = { members: [
    { id:"a", name:"Alpha", model:"a", endpoint }, { id:"b", name:"Beta", model:"b", endpoint },
  ] }
  await writeFile(path, JSON.stringify(config))

  const proc = spawn(process.execPath, [entry], {
    cwd:dir, stdio:["pipe","pipe","pipe"],
    env:{ PATH:dirname(process.execPath), HOME:dir, TMPDIR:dir, USERPROFILE:dir, TEMP:dir,
      ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}), CONCLAVE_CONFIG:path },
  })
  const closed = once(proc, "close")
  const replies = new Map(), seen = new Map()
  const output = createInterface({ input:proc.stdout })
  let stderr = "", invalidOutput = false, nextId = 0
  proc.stderr.setEncoding("utf8").on("data", text => { stderr = (stderr+text).slice(-8192) })
  output.on("line", line => {
    let msg
    try { msg = JSON.parse(line) } catch { invalidOutput = true; return }
    if (!Object.hasOwn(msg, "id")) return
    seen.set(msg.id, msg)
    replies.get(msg.id)?.resolve(msg)
    replies.delete(msg.id)
  })
  t.after(async () => {
    proc.stdin.end()
    try { await bounded(closed, "server exit", 2000) } catch { proc.kill("SIGKILL"); await bounded(closed,"killed child") }
    output.close()
    const stopped = once(provider,"close")
    provider.close()
    provider.closeAllConnections()
    await stopped
    await rm(dir,{ recursive:true, force:true })
  })
  function send(msg) { proc.stdin.write(JSON.stringify({jsonrpc:"2.0", ...msg}) + "\n") }
  function request(method, params) {
    const id = ++nextId, waiting = deferred()
    replies.set(id,waiting)
    send({id,method,params})
    return {id, promise:waiting.promise}
  }
  const init = await bounded(Promise.race([
    request("initialize", {protocolVersion:"2025-11-25", capabilities:{}, clientInfo:{name:"fixture",version:"1"}}).promise,
    closed.then(([code,signal]) => { throw new Error(`Server exited before initialization: ${code ?? signal}`) }),
  ]),"MCP init")
  assert.equal(init.result.serverInfo.name,"conclave")
  send({method:"notifications/initialized"})
  return {
    path, config, arrived:arrived.promise, departed:departed.promise, closed, seen,
    diagnostics:()=>({stderr,invalidOutput}), send,
    hold(value) { hold = value }, pad(value) { padded = value }, heldCount:()=>heldCalls, successfulCalls:()=>[...calls.values()].reduce((a,b)=>a+b,0),
    call:(args={task:"test"})=>request("tools/call",{name:"deliberate",arguments:args}),
    close:()=>proc.stdin.end(),
  }
}

function toolResult(reply) {
  assert.equal(reply.error, undefined)
  return {error:reply.result.isError === true, data:JSON.parse(reply.result.content[0].text)}
}

test("M4 stdio: overlap returns BUSY, cancellation closes in-flight calls and the next debate can finish", async t => {
  const f = await fixture(t)
  f.hold(true)
  const first = f.call()
  await bounded(f.arrived, "held provider requests")
  const busy = toolResult(await bounded(f.call().promise,"second call"))
  assert.deepEqual([busy.error,busy.data.code],[true,"BUSY"])
  f.send({method:"notifications/cancelled",params:{requestId:first.id,reason:"private-fixture-cancel-reason"}})
  await bounded(f.departed,"provider requests closed after cancel")
  f.hold(false)
  let r
  for (let i=0;i<30;i++) {
    r = toolResult(await bounded(f.call().promise,"recovery call"))
    if (!r.error || r.data.code!=="BUSY") break
    await delay(20)
  }
  assert.equal(r.error,false)
  assert.equal(r.data.recommended,"Alpha")
  assert.equal(r.data.converged,true)
  assert.equal(f.heldCount(),2)
  assert.equal(f.successfulCalls(),4)
  assert.equal(f.seen.has(first.id),false,"MCP must not reply to a cancelled request")
  assert.doesNotMatch(f.diagnostics().stderr,/private-fixture-cancel-reason/)
  assert.equal(f.diagnostics().invalidOutput,false)
})

test("M4 stdio: malformed config and input byte limits return classified errors without disclosing data", async t => {
  const f = await fixture(t)
  await writeFile(f.path,'{"private-config-marker-6ef":}')
  const err=toolResult(await bounded(f.call().promise,"invalid config"))
  assert.equal(err.error,true)
  assert.deepEqual(err.data,{code:"INVALID_CONFIG",message:"The Conclave configuration is not valid: the file is not valid JSON in UTF-8."})
  assert.doesNotMatch(JSON.stringify(err.data),/private-config-marker-6ef|team\.json|Unexpected token/)
  assert.doesNotMatch(f.diagnostics().stderr,/private-config-marker-6ef|team\.json/)
  const tooBig=toolResult(await bounded(f.call({task:"語".repeat(8000),context:"語".repeat(4000)}).promise,"oversized utf8"))
  assert.equal(tooBig.data.code,"INVALID_INPUT")
  assert.equal(f.successfulCalls(),0)
  await writeFile(f.path,JSON.stringify(f.config))
  const recovered=toolResult(await bounded(f.call().promise,"fixed config"))
  assert.equal(recovered.error,false)
  assert.deepEqual(Object.keys(recovered.data).sort(),["converged","mode","recommended","rounds","subteams","transcript"])
})

test("M4 stdio: EOF aborts in-flight providers and exits without terminating the child from the test", async t => {
  const f = await fixture(t)
  f.hold(true)
  const inflight=f.call()
  await bounded(f.arrived,"provider requests before EOF")
  f.close()
  const [exit] = await bounded(Promise.all([f.closed, f.departed]),"natural exit after EOF")
  assert.deepEqual(exit,[0,null])
  assert.equal(f.seen.has(inflight.id),false)
  assert.equal(f.heldCount(),2)
  assert.equal(f.diagnostics().invalidOutput,false)
})

test("M4 stdio: configured deadline stops hanging providers; insufficient output-token credit starts no call", async t => {
  const f=await fixture(t)
  const members=f.config.members.map(m=>({...m, adapter:"openai-compatible", allowPrivateNetwork:true}))
  const v2 = {configVersion:2, members}
  await writeFile(f.path, JSON.stringify({...v2,policy:{deadlineMs:450,providerTimeoutMs:2000}}))
  f.hold(true)
  const reply = f.call()
  await bounded(f.arrived,"stalled participants")
  assert.deepEqual(toolResult(await bounded(reply.promise,"deadline result")).data.code, "DEADLINE")
  await bounded(f.departed,"deadline closed upstream requests")
  f.hold(false)
  await writeFile(f.path, JSON.stringify({...v2,policy:{reservedTokens:1}}))
  const exhausted = toolResult(await bounded(f.call().promise,"token credit result"))
  assert.deepEqual([exhausted.error,exhausted.data.code],[true,"BUDGET_EXHAUSTED"])
  assert.equal(f.successfulCalls(),0)
  assert.equal(f.heldCount(),2)
  await writeFile(f.path,JSON.stringify(f.config))
  const final = toolResult(await bounded(f.call().promise,"post-timeout success"))
  assert.equal(final.data.converged,true)
  assert.equal(f.successfulCalls(),4)
})

test("M4 stdio: the serialized legacy tool text remains within the envelope byte limit after escaping", async t => {
  const f = await fixture(t)
  f.pad(true)
  const reply = await bounded(f.call().promise, "bounded envelope")
  assert.ok(Buffer.byteLength(reply.result.content[0].text) <= 32 * 1024)
  const r = toolResult(reply)
  assert.equal(r.error, false)
  assert.equal(r.data.recommended, "Alpha")
  assert.equal(r.data.converged, true)
  assert.match(r.data.transcript, /^\[Earlier transcript truncated\]/)
})

test("M4 stdio: the first validated recipient origins are pinned, including anonymous providers", async t => {
  const f = await fixture(t)
  const first = toolResult(await bounded(f.call().promise, "pin installed config"))
  assert.equal(first.error, false)
  assert.equal(f.successfulCalls(), 4)

  // A different loopback port is a different origin, even with no credential.
  let otherCalls = 0
  const other = createServer((_, res) => { otherCalls++; res.writeHead(503); res.end() })
  other.listen(0, "127.0.0.1")
  await once(other, "listening")
  t.after(async () => {
    const closed = once(other, "close")
    other.close()
    other.closeAllConnections()
    await closed
  })
  const members = [...f.config.members]
  members[1] = {...members[1], endpoint:`http://127.0.0.1:${other.address().port}/v1/chat/completions`}
  await writeFile(f.path, JSON.stringify({members}))
  const denied = toolResult(await bounded(f.call({task:"fixture", context:"synthetic test context"}).promise, "reject new recipient"))
  assert.deepEqual([denied.error, denied.data.code], [true, "INVALID_CONFIG"])
  assert.match(denied.data.message, /restart the server to accept it/)
  assert.equal(otherCalls, 0)
  assert.equal(f.successfulCalls(), 4, "reject the entire mixed config before any participant starts")

  const rerouted = f.config.members.map(m => ({...m, endpoint:new URL("/updated/chat", m.endpoint).href}))
  await writeFile(f.path, JSON.stringify({members:rerouted}))
  const sameOrigin = toolResult(await bounded(f.call().promise, "reload same origin after rejection"))
  assert.equal(sameOrigin.error, false)
  assert.equal(sameOrigin.data.recommended, "Alpha")
  assert.equal(f.successfulCalls(), 8)
})
