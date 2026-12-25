// Checks the operator's own team against its real providers. It spends their credit, so
// nothing runs without --spend, and no test, CI job or package script passes that flag.
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"

// Synthetic: no user data travels, and two or more defensible plans exist.
const task = `Plan, without writing the code, how to add a "resume" option to a small command-line tool that downloads
a list of files over HTTPS. A download may stop at any point, the file may have changed on the server in the
meantime, and two copies of the tool may run at once. State the approach, the order of the steps, the risks and
how to verify it.`

const mode = process.argv.includes("--subteams") ? "subteams" : "debate"
if (!process.argv.includes("--spend") || !process.env.CONCLAVE_CONFIG) {
  process.stderr.write(`Usage: CONCLAVE_CONFIG=/absolute/team.json npm run live:check -- --spend [--subteams]
One ${mode} with every member of that file. It calls real providers and they bill it.
The answers are not stored; only the plan, the votes and the failures are printed.\n`)
  process.exit(2)
}
const client = new Client({ name: "conclave-live-check", version: "1" })
// The keys stay in this environment; the server reads only the names the team file refers to.
await client.connect(new StdioClientTransport({ command: process.execPath, args: [fileURLToPath(new URL("../src/server.ts", import.meta.url))],
  env: process.env, stderr: "inherit" }))
const reply = await client.callTool({ name: "deliberate_v2", arguments: { task, mode } }, undefined, { timeout: 960_000 })
await client.close()
const r = reply.structuredContent
if (!r) throw new Error("The server returned no structured result")
const valid = r.coverage === "complete" && r.recommendation !== null
const lines = [
  `${valid ? "OK" : "INCOMPLETE"}: coverage ${r.coverage}, decision ${r.decision}, stopped by ${r.stopReason}, mode ${r.effectiveMode}${r.fallbackReason ? ` (${r.fallbackReason})` : ""}`,
  `${r.budget.calls} calls, ${Math.round(r.budget.durationMs / 1000)} s, ${r.budget.observedTokens ?? "unknown"} tokens reported by ${r.budget.usageReports} replies`,
  ...(r.error ? [r.error.message] : []),
  ...r.failures.map(f => `- ${f.participantId}, ${f.phase} round ${f.round}: ${f.code}${f.status === undefined ? "" : ` (HTTP ${f.status})`}`),
  ...(r.recommendation ? [`\n${r.recommendation.rationale}\n\n${r.recommendation.proposal}`] : []),
]
process.stdout.write(lines.join("\n") + "\n")
process.exitCode = valid ? 0 : 1
