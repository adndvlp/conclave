import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { createServer } from "node:http"
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const executable = resolve(process.argv[2])
const cwd = await mkdtemp(join(tmpdir(), "conclave-opencode-"))
const env = { ...process.env, HOME: cwd, XDG_CONFIG_HOME: join(cwd, "cfg"), XDG_DATA_HOME: join(cwd, "data"),
  XDG_STATE_HOME: join(cwd, "state"), XDG_CACHE_HOME: join(cwd, "cache"), OPENCODE_DISABLE_AUTOUPDATE: "true",
  CONCLAVE_TEST_KEY: "fixture-not-a-real-key", OPENCODE_PERMISSION: JSON.stringify({ "*": "deny", "conclave*": "allow", "execute": "allow" }) }
delete env.OPENCODE_CONFIG
delete env.OPENCODE_CONFIG_CONTENT
const cli = (...args) => promisify(execFile)(executable, args, { cwd, env, timeout: 35_000, maxBuffer: 2_000_000 })
const { stdout: version } = await cli("--version")
const v2 = /(?:^|\s)v?2\./.test(version)
const endpoint = (relative) => fileURLToPath(new URL(relative, import.meta.url))
const counters = { alpha: 0, beta: 0, controller: 0 }
let seenTool = ""
let gotRecommendation = false

const fake = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404).end(); return
  }
  const data = JSON.parse(Buffer.concat(chunks))
  const id = "chatcmpl-fixture"
  const created = 1
  if (data.model === "alpha" || data.model === "beta") {
    const count = ++counters[data.model]
    const content = count === 1 ? "PROPOSE:write a deterministic test" : data.model === "alpha" ? "LEAD:tested" : "SUPPORT:Alpha:evidence"
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({
      id, created, object: "chat.completion", model: data.model, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
    }))
    return
  }
  counters.controller++
    
  const tool = data.tools?.map((t) => t.function?.name).find((n) => n === "execute")
  let delta, finish
  if (!seenTool && tool) {
    seenTool = tool
    finish = "tool_calls"
    delta = { role: "assistant", tool_calls: [{ index: 0, id: "call_conclave", type: "function", function: { name: tool, arguments: JSON.stringify({ code: 'return await tools.conclave.deliberate({task: "design a test-only fixture"});' }) } }] }
  } else {
    gotRecommendation ||= data.messages.some((m) => m.role === "tool" && JSON.stringify(m.content).includes('recommended'))
    finish = "stop"
    delta = { role: "assistant", content: gotRecommendation ? "CONCLAVE_SMOKE_OK" : "CONCLAVE_SMOKE_NO_RESULT" }
  }
  const chunk = (d, f) => ({ id, created, model: "controller", object: "chat.completion.chunk", choices: [{ index: 0, delta: d, finish_reason: f }] })
  res.writeHead(200, { "Content-Type": "text/event-stream" }).end([
    chunk(delta, null), chunk({}, finish),
  ].map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n")
})
await new Promise((done) => fake.listen(0, "127.0.0.1", done))
const baseURL = `http://127.0.0.1:${fake.address().port}/v1`
const config = JSON.parse(await readFile(endpoint(v2 ? "../examples/opencode-v2.json" : "../examples/opencode-v1.json"), "utf8"))
const local = v2 ? config.mcp.servers.conclave : config.mcp.conclave
if (v2) local.codemode = true
local.command = [process.execPath, endpoint("../src/server.ts")]
local.environment.CONCLAVE_CONFIG = join(cwd, "team.json")
const models = { controller: { name: "Controller", tool_call: true } }
if (v2) config.providers = { fixture: { name: "Fixture", env: ["CONCLAVE_TEST_KEY"], package: "@opencode/ai/providers/openai-compatible", settings: { baseURL }, models } }

delete config.$schema
await mkdir(join(cwd, "cfg"), { recursive: true })
await writeFile(join(cwd, "opencode.json"), JSON.stringify(config))
await writeFile(local.environment.CONCLAVE_CONFIG, JSON.stringify({ members: ["alpha", "beta"].map((model) => ({
  id: model, name: model === "alpha" ? "Alpha" : "Beta", model, endpoint: baseURL + "/chat/completions",
})) }))
let host
try {
  let connection = []
  if (v2) {
    host = spawn(executable, ["serve", "--hostname", "127.0.0.1", "--port", "0"], { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    let output = ""
    const address = await new Promise((ok, fail) => {
      const timer = setTimeout(() => fail(new Error("OpenCode v2 did not start")), 10000)
      host.once("error", (err) => { clearTimeout(timer); fail(err) })
      host.stdout.on("data", (data) => {
        output += data
        const url = /server listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1]
        const key = /server password (\S+)/.exec(output)?.[1]
        if (url && key) { clearTimeout(timer); env.OPENCODE_PASSWORD = key; ok(url) }
      })
      host.once("exit", () => { clearTimeout(timer); fail(new Error("OpenCode v2 exited before startup")) })
    })
    connection = ["--server", address]
    let listing = ""
    for (let i = 0; i < 15; i++) {
      listing = (await cli("mcp", "list", ...connection)).stdout
      if (/conclave\s+connected/.test(listing)) break
      await new Promise((done) => setTimeout(done, 300))
    }
    assert.match(listing, /conclave\s+connected/)
  }
  if (!v2) {
    const result = await cli("mcp", "list")
    assert.match(result.stdout, /conclave[^\n]*connected/)
    console.log(`OpenCode ${version.trim()}: MCP connection verified (not a full host debate).`)
  } else {
    const result = await cli("run", ...connection, "--model", "fixture/controller", "--format", "json", "Invoke Conclave for this synthetic test.")
    assert.ok(seenTool, `Conclave tool was not advertised: ${result.stdout.slice(-2500)} ${result.stderr.slice(-1000)}`)
    assert.equal(counters.alpha, 2)
    assert.equal(counters.beta, 2)
    assert.equal(gotRecommendation, true)
    assert.match(result.stdout, /CONCLAVE_SMOKE_OK/)
    console.log(`${version.trim()}: ${seenTool} completed four mock model calls and returned a recommendation to OpenCode.`)
  }
} catch(e) {
  console.error(e.stdout?.slice(-5000), e.stderr?.slice(-2000), counters, seenTool)
  throw e
} finally {
  if (host && host.exitCode === null) {
    host.kill(); await new Promise((done) => host.once("exit", done))
  }
  fake.closeAllConnections()
  await new Promise((done) => fake.close(done))
  await rm(cwd, { recursive: true, force: true })
}
