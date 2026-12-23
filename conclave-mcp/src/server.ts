import { isAbsolute } from "node:path"
import { readFile } from "node:fs/promises"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod/v4"
import { runDebate, runBreakingTeams } from "./debate.ts"
import type { Participant } from "./schema.ts"

const member = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_.:-]+$/).max(80),
  name: z.string().trim().min(1).max(60),
  model: z.string().trim().min(1).max(200),
  endpoint: z.url({ protocol: /^https?$/ }),
  tokenParameter: z.enum(["max_tokens", "max_completion_tokens"]).default("max_tokens"),
  apiKeyEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional(),
})
const configSchema = z.object({ members: z.array(member).min(2).max(8), rounds: z.number().int().min(2).max(4).default(3), maxSubTeams: z.number().int().min(2).max(4).default(3) })

function createParticipant(m: z.infer<typeof member>): Participant {
  const url = new URL(m.endpoint)
  if (url.username || url.password || url.search || url.hash) throw new Error("Use a plain Chat Completions endpoint URL")
  if (url.protocol !== "https:" && !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) {
    throw new Error("Remote model endpoints must use HTTPS")
  }
  const key = m.apiKeyEnv ? process.env[m.apiKeyEnv] : undefined
  if (m.apiKeyEnv && !key) throw new Error(`Missing environment variable: ${m.apiKeyEnv}`)
  return {
    model: { id: m.id, name: m.name, providerID: url.hostname },
    async complete(messages, { signal, maxOutputTokens }) {
      const headers = { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) }
      const response = await fetch(url, {
        method: "POST", redirect: "error", headers, signal,
        body: JSON.stringify({ model: m.model, messages, [m.tokenParameter]: maxOutputTokens, stream: false }),
      })
      if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`Model endpoint returned HTTP ${response.status}`)
      }
      const parsed = await response.json()
      const choice = parsed?.choices?.[0]
      if (choice?.finish_reason === "length" || choice?.finish_reason === "content_filter")
        throw new Error("Incomplete model response")
      const value = choice?.message?.content
      if (typeof value !== "string" || !value.trim()) throw new Error("Model returned no text")
      return value
    },
  }
}

const server = new McpServer({ name: "conclave", version: "0.1.0" })
let busy = false
server.registerTool("deliberate", {
  description: "Run Conclave's multi-model deliberation for a coding task. Sends the task and supplied context to configured model endpoints. Returns an advisory transcript and recommendation only; never runs commands or edits files.",
  inputSchema: {
    task: z.string().trim().min(1).max(8000),
    context: z.string().max(12000).optional().describe("Optional context explicitly selected for the configured models"),
    mode: z.enum(["debate", "subteams"]).optional().describe("Defaults to debate; subteams uses the original Breaking Teams deliberation"),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
}, async ({ task, context, mode }, { signal }) => {
  if (busy) return { isError: true, content: [{ type: "text", text: "A Conclave debate is already running." }] }
  busy = true
  try {
    const path = process.env.CONCLAVE_CONFIG
    if (!path || !isAbsolute(path)) throw new Error("Set CONCLAVE_CONFIG to an absolute config path")
    const cfg = configSchema.parse(JSON.parse(await readFile(path, "utf8")))
    const participants = cfg.members.map(createParticipant)
    const request = context ? `${task}\n\nContext:\n${context}` : task
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(150_000)])
    const result = mode === "subteams"
      ? await runBreakingTeams(participants, request, "", cfg.rounds, 2, cfg.maxSubTeams, 1, undefined, undefined, deadline)
      : await runDebate(participants, request, "", cfg.rounds, 2, 1, 1, undefined, undefined, deadline)
    if (!result.implementer) {
      const code = "coverage" in result && result.coverage === "failed" ? "PROVIDERS_FAILED" : "NO_QUORUM"
      return { isError: true, content: [{ type: "text", text: JSON.stringify({ code, message: "No eligible Conclave recommendation." }) }] }
    }
    const transcript = result.thread.length > 24_000 ? "[Earlier transcript truncated]\n" + result.thread.slice(-24_000) : result.thread
    const data = {
      mode: "effectiveMode" in result ? result.effectiveMode : "debate", recommended: result.implementer.model.name, converged: result.converged,
      rounds: "effectiveMode" in result && result.effectiveMode === "subteams" ? result.globalRounds : result.rounds,
      subteams: "subTeams" in result ? result.subTeams.map(({ name, focus, status }) => ({ name, focus, status })) : [],
      transcript,
    }
    return { content: [{ type: "text", text: JSON.stringify(data) }] }
  } catch (err) {
    return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : "Conclave failed" }] }
  } finally {
    busy = false
  }
})

await server.connect(new StdioServerTransport())
