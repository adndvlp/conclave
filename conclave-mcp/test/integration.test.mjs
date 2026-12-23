import test from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { runDebate, runBreakingTeams, parseSignal } from "../src/debate.ts"

function bot(name, replies) {
  let i = 0
  return { model: { id: name, name, providerID: "fixture" }, complete: async () => {
    const value = replies[i++ % replies.length]
    if (value instanceof Error) throw value
    return value
  } }
}

test("extracts signals by phase", () => {
  assert.equal(parseSignal("idea\n**SUPPORT:Alpha:clear**", 2).target, "Alpha")
  assert.equal(parseSignal("SUPPORT:Alpha", 1), null)
  assert.equal(parseSignal("BREAK:ui:layout:Beta", 1).invites[0], "Beta")
  assert.equal(parseSignal("BROADCAST:keep headers", 2, true).payload, "keep headers")
})
test("endorsed member wins, and total provider failure is not consensus", async () => {
  const win = await runDebate([bot("Alpha", ["PROPOSE:test", "LEAD:tests"]), bot("Beta", ["QUESTION:scope", "SUPPORT:Alpha:evidence"])], "fixture")
  assert.equal(win.implementer.model.id, "Alpha")
  assert.equal(win.converged, true)
  await assert.rejects(runDebate([bot("Alpha", [new Error("bad")]), bot("Beta", [new Error("bad")])], "fixture"), /No Conclave participant responded/)
})
test("majority extension stays within budget; cancellation propagates", async () => {
  const p = [bot("Alpha", ["PROPOSE:test", "EXTEND:more"]), bot("Beta", ["PROPOSE:scope", "EXTEND:more"])]
  const r = await runDebate(p, "fixture", "", 2, 2, 1)
  assert.equal(r.rounds, 3)
  assert.equal(r.extensions, 1)
  await assert.rejects(runDebate(p, "fixture", "", 2, 2, 0, 1, undefined, undefined, AbortSignal.abort(new Error("cancelled"))), /cancelled/)
})
test("Breaking Teams groups members and exchanges broadcasts", async () => {
  const p = [bot("Alpha", ["BREAK:logic:tests:Beta", "PROPOSE:test", "BROADCAST:complete", "LEAD:tests", "PASS"]),
    bot("Beta", ["PASS", "PROPOSE:fixtures", "PASS", "SUPPORT:Alpha:evidence", "PASS"]),
    bot("Gamma", ["BREAK:docs:examples:Delta", "PROPOSE:docs", "PASS", "LEAD:docs", "PASS"]),
    bot("Delta", ["PASS", "PROPOSE:readme", "PASS", "ALIGN:Gamma:evidence", "PASS"])]
  const r = await runBreakingTeams(p, "fixture")
  assert.equal(r.subTeams.length, 2)
  assert.equal(r.subTeamImplementers.length, 2)
  assert.equal(r.converged, true)
  assert.match(r.thread, /BROADCAST:complete/)
})
test("MCP runs a full debate over stdio against a loopback model fixture", async () => {
  const dir = await mkdtemp(join(tmpdir(), "conclave-mcp-"))
  const requests = []
  const upstream = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const data = JSON.parse(Buffer.concat(chunks))
    requests.push(data)
    const first = requests.filter((r) => r.model === data.model).length === 1
    const content = first ? "PROPOSE:preserve the original parser" : data.model === "a" ? "LEAD:tested" : "SUPPORT:Alpha:tested"
    res.setHeader("Content-Type", "application/json")
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve))
  const endpoint = `http://127.0.0.1:${upstream.address().port}/v1/chat/completions`
  const path = join(dir, "team.json")
  await writeFile(path, JSON.stringify({ members: [
    { id: "a", name: "Alpha", model: "a", endpoint }, { id: "b", name: "Beta", model: "b", endpoint },
  ] }))
  const client = new Client({ name: "contract-test", version: "1.0.0" })
  const transport = new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../src/server.ts", import.meta.url))], env: { ...process.env, CONCLAVE_CONFIG: path } })
  try {
    await client.connect(transport)
    assert.equal((await client.listTools()).tools[0].name, "deliberate")
    const reply = await client.callTool({ name: "deliberate", arguments: { task: "design a deterministic fixture" } })
    assert.equal(reply.isError, undefined)
    const data = JSON.parse(reply.content[0].text)
    // Strict legacy consumer: keep this tool's successful text payload stable.
    assert.deepEqual(Object.keys(data).sort(), ["converged", "mode", "recommended", "rounds", "subteams", "transcript"])
    assert.equal(data.mode, "debate")
    assert.equal(data.rounds, 2)
    assert.deepEqual(data.subteams, [])
    assert.match(data.transcript, /SUPPORT:Alpha:tested/)
    assert.equal(data.recommended, "Alpha")
    assert.equal(data.converged, true)
    assert.equal(requests.length, 4)
    assert.ok(requests.every((r) => r.tools === undefined && r.stream === false))
  } finally {
    await client.close()
    upstream.closeAllConnections()
    await new Promise((resolve) => upstream.close(resolve))
    await rm(dir, { recursive: true, force: true })
  }
})
