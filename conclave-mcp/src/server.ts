import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { z } from "zod/v4"
import { createParticipant } from "./adapters/factory.ts"
import { parseSecretOrigins } from "./adapters/secret-origins.ts"
import { loadConfig } from "./config.ts"
import { runBreakingTeams, runDebate } from "./debate.ts"
import { Fault, MAX_DEADLINE_MS, RequestScope, failureCode, truncateUtf8 } from "./policy.ts"

import type { ErrorCode, PolicyEvent } from "./policy.ts"
import { providersFailed, requestFailed } from "./transport/errors.ts"
import { errorV2, projectV2, resultSchema, traceCollector } from "./transport/result-v2.ts"
import type { Context, Mode } from "./transport/result-v2.ts"

const server = new McpServer({ name: "conclave", version: "0.1.0" })
const disconnected = new AbortController()
// Immutable trust-on-first-valid-config recipient set for this MCP process. An
// edit to a reloaded config alone cannot introduce a new task/context recipient.
let approvedOrigins: ReadonlySet<string> | undefined
let busy = false
const warned = new Set<string>()
function warnOnce(code: string) {
  // Only predefined, non-sensitive compatibility warnings are emitted. No
  // endpoint, secret-ref name, filename, caller context, or prompt enters logs.
  if ((code === "LEGACY_UNKNOWN_FIELDS" || code === "LOCAL_OR_PRIVATE_ENDPOINT") && !warned.has(code)) {
    warned.add(code)
    process.stderr.write(JSON.stringify({ event: "config_warning", code }) + "\n")
  }
}

// Codes and human-readable messages, never exception text, config paths, or cancellation reasons.
const toolError = (code: string, message: string) => ({
  isError: true, content: [{ type: "text" as const, text: JSON.stringify({ code, message }) }],
})

const tool = {
  description: "Run Conclave's multi-model deliberation for a coding task. Sends the task and supplied context to configured model endpoints. Returns an advisory transcript and recommendation only; never runs commands or edits files.",
  inputSchema: {
    task: z.string().trim().min(1).max(8000),
    context: z.string().max(12000).optional().describe("Optional context explicitly selected for the configured models"),
    mode: z.enum(["debate", "subteams"]).optional().describe("Defaults to debate; subteams uses the original Breaking Teams deliberation"),
  },
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
} as const

type Extra = { signal:AbortSignal; _meta?:{progressToken?:string|number}
  sendNotification:(n:{method:"notifications/progress";params:{progressToken:string|number;progress:number;message:string}})=>Promise<void> }

async function deliberate(version:1|2, {task,context,mode}:{task:string;context?:string;mode?:Mode}, {signal,_meta,sendNotification}:Extra) {
  const requested=mode??"debate", startedAt=performance.now()
  const state:Context={requested,requestId:crypto.randomUUID(),startedAt,planned:0,log:traceCollector()}
  const reject = (code:ErrorCode,message:string) => version===1 ? toolError(code,message) : errorV2(state,code,message)
  if (busy) return reject("BUSY", "A Conclave debate is already running.")
  if (Buffer.byteLength(task) + Buffer.byteLength(context ?? "") > 32 * 1024)
    return reject("INVALID_INPUT", "Task and context exceed the byte limit.")

  // Opt-in by the client: a host may extend its own timeout while rounds keep finishing.
  // Only the phase and round number leave through this channel.
  const progressToken = _meta?.progressToken
  let progress = 0
  const event = (e:PolicyEvent) => {
    if (version===2) state.log.event(e)
    if (progressToken !== undefined && e.type==="round_finished" && !signal.aborted)
      void sendNotification({method:"notifications/progress",params:{progressToken,progress:++progress,message:`${e.phase} round ${e.round} finished`}}).catch(()=>{})
  }
  busy = true
  const hardLimit = new AbortController()
  // Config may choose a shorter duration; elapsed time loading it counts toward that deadline.
  const timer = setTimeout(() => hardLimit.abort(new Fault("DEADLINE")), MAX_DEADLINE_MS)
  timer.unref()
  const outer = AbortSignal.any([signal, disconnected.signal, hardLimit.signal])
  let scope: RequestScope | undefined
  try {
    outer.throwIfAborted()
    const cfg = await loadConfig(process.env.CONCLAVE_CONFIG, outer)
    outer.throwIfAborted()
    for (const warning of cfg.warnings) warnOnce(warning)
    state.planned = cfg.rounds
    scope = state.scope = new RequestScope(requested, cfg.policy, outer, startedAt, {event})
    scope.check()
    const trust = parseSecretOrigins(process.env.CONCLAVE_SECRET_ORIGINS)
    const participants = cfg.members.map(member => createParticipant(member, name => process.env[name], trust))
    // Validate all credential bindings before accepting *any* first snapshot.
    // URL.origin canonically compares scheme + host + effective port, not path.
    const origins = new Set(cfg.members.map(member => new URL(member.endpoint).origin))
    if (approvedOrigins) {
      for (const origin of origins) if (!approvedOrigins.has(origin))
        throw new Fault("INVALID_CONFIG", { detail: "an endpoint has an origin that was not in the file when the server started; restart the server to accept it" })
    } else {
      approvedOrigins = origins
    }
    const result = requested === "subteams"
      ? await runBreakingTeams(participants, task, "", cfg.rounds, 2, cfg.maxSubTeams, 1, undefined, undefined, scope.signal, cfg.maxGlobalRounds, scope, context)
      : await runDebate(participants, task, "", cfg.rounds, 2, 1, 1, undefined, undefined, scope.signal, scope, context)
    scope.halted() // a deadline keeps the result it could still reach; a cancellation does not
    if (version===2) {
      await scope.drain()
      scope.halted()
      scope.dispose() // record terminal event before producing the public trace
      return projectV2(state,result)
    }
    if (!result.implementer) {
      const code = result.stopReason === "budget_exhausted" ? "BUDGET_EXHAUSTED" :
        result.coverage === "failed" ? "PROVIDERS_FAILED" : "NO_QUORUM"
      return toolError(code, code === "PROVIDERS_FAILED" ? providersFailed(result.failures) : "No eligible Conclave recommendation.")
    }
    const marker = "[Earlier transcript truncated]\n"
    const transcript = truncateUtf8(result.thread, 24_000, marker)
    const data = {
      mode: "effectiveMode" in result ? result.effectiveMode : "debate", recommended: result.implementer.model.name, converged: result.converged,
      rounds: "effectiveMode" in result && result.effectiveMode === "subteams" ? result.globalRounds : result.rounds,
      subteams: "subTeams" in result ? result.subTeams.map(({ name, focus, status }) => ({ name, focus, status })) : [],
      transcript,
    }
    // JSON escaping expands certain valid Unicode/control characters. Bound the
    // actual serialized tool payload, not only the UTF-8 transcript before encoding.
    const envelopeLimit = 32 * 1024
    let encoded = JSON.stringify(data)
    let allowance = Buffer.byteLength(data.transcript)
    while (Buffer.byteLength(encoded) > envelopeLimit && allowance > 0) {
      allowance = Math.floor(allowance / 2)
      data.transcript = truncateUtf8(result.thread, allowance, marker)
      encoded = JSON.stringify(data)
    }
    if (Buffer.byteLength(encoded) > envelopeLimit)
      return toolError("RESPONSE_LIMIT", "The recommendation exceeds the output limit.")
    return { content: [{ type: "text" as const, text: encoded }] }
  } catch (err) {
    // At the MCP boundary even arbitrary host/provider exceptions and abort reasons are untrusted.
    const code = hardLimit.signal.aborted ? "DEADLINE" :
      outer.aborted ? "CANCELLED" : err instanceof Fault ? failureCode(err) : "INTERNAL"
    if (scope && version===2) { await scope.drain(); scope.dispose() }
    return reject(code, requestFailed(code, err instanceof Fault ? err.detail : undefined))
  } finally {
    try {
      await scope?.drain()
    } finally {
      clearTimeout(timer)
      scope?.dispose()
      busy = false
    }
  }
}
server.registerTool("deliberate",tool,(args,extra)=>deliberate(1,args,extra))
server.registerTool("deliberate_v2",{...tool,outputSchema:resultSchema,
  description:tool.description+" Use this instead of deliberate for versioned evidence, budgets and outcome. Do not call both for the same task."
},(args,extra)=>deliberate(2,args,extra))

// SDK stdio handles data/error, but EOF is not a protocol message. A host that
// closes its write pipe must not leave a debate (or a provider connection) alive.
const shutdown = () => {
  if (disconnected.signal.aborted) return
  disconnected.abort()
  void server.close().catch(() => { process.exitCode = 1 })
}
server.server.onclose = () => disconnected.abort()
process.stdin.once("end", shutdown)
process.stdin.once("close", shutdown)
process.stdin.once("error", shutdown)
process.stdout.once("error", shutdown)
await server.connect(new StdioServerTransport())
