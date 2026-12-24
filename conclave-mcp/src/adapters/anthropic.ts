import type { AnthropicConfig } from "../config.ts"
import { Fault } from "../policy.ts"
import type { ModelMessage, Participant } from "../schema.ts"
import { destination } from "./endpoint.ts"
import { postJson } from "./http-json.ts"
import { assertOutputLimit, checkedText, memberFault, prepareProfile, tokenCount } from "./profile.ts"
import type { SecretOrigins } from "./secret-origins.ts"

const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
const invalid = () => new Fault("INVALID_INPUT")
const protocol = () => new Fault("PROVIDER_PROTOCOL")

function turns(input: ModelMessage[]) {
  if (!Array.isArray(input)) throw invalid()
  const system: { type: "text"; text: string }[] = []
  const messages: { role: "user" | "assistant"; content: string }[] = []
  for (const message of input) {
    if (!message || typeof message.content !== "string" || !message.content.trim() || !message.content.isWellFormed()) throw invalid()
    if (message.role === "system" && !messages.length) {
      system.push({ type: "text", text: message.content })
      continue
    }
    if (message.role !== "user" && message.role !== "assistant") throw invalid()
    if (!messages.length && message.role !== "user") throw invalid()
    messages.push({ role: message.role, content: message.content })
  }
  // A trailing assistant turn would be a prefilled answer, not a new ballot.
  if (messages.at(-1)?.role !== "user") throw invalid()
  return { ...(system.length ? { system } : {}), messages }
}

function observedInput(usage: Record<string, unknown>) {
  const base = tokenCount(usage.input_tokens)
  const cacheWrite = tokenCount(usage.cache_creation_input_tokens ?? 0)
  const cacheRead = tokenCount(usage.cache_read_input_tokens ?? 0)
  if (base !== undefined && cacheWrite !== undefined && cacheRead !== undefined)
    return tokenCount(base + cacheWrite + cacheRead)
}

// POST /v1/messages (direct HTTP, version pinned). No tools, assistant prefill,
// beta headers, streaming, continuation of paused turns, or CLI credentials.
export function createAnthropicParticipant(m: AnthropicConfig, lookupSecret: (name: string) => string | undefined, grants?: SecretOrigins): Participant {
  const url = destination(m.endpoint, m.allowPrivateNetwork, `member ${m.id}: endpoint`).url
  if (url.pathname !== "/v1/messages") throw memberFault(m, "endpoint path must be /v1/messages for this adapter")
  if (url.origin === "https://api.anthropic.com" && !m.secretRef) throw memberFault(m, "secretRef is required for this endpoint")
  const { dest, key, model } = prepareProfile(m, lookupSecret, grants)
  const headers: Record<string, string> = { "anthropic-version": "2026-10-21" }
  if (key) headers["x-api-key"] = key
  return {
    model,
    async complete(input, { signal, maxOutputTokens, onBytes, onUsage }) {
      assertOutputLimit(maxOutputTokens)
      const body = { model: m.model, ...turns(input), max_tokens: maxOutputTokens, stream: false }
      const data = await postJson(dest, body, headers, signal, onBytes)
      if (!record(data)) throw protocol()
      // A truncated or refused reply was still generated: report its usage first.
      if (record(data.usage)) {
        const inputTokens = observedInput(data.usage), outputTokens = tokenCount(data.usage.output_tokens)
        if (inputTokens !== undefined || outputTokens !== undefined) onUsage?.({ inputTokens, outputTokens })
      }
      if (data.type !== "message" || data.role !== "assistant") throw protocol()
      if (data.stop_reason === "max_tokens" || data.stop_reason === "model_context_window_exceeded") throw new Fault("PROVIDER_TRUNCATED")
      if (data.stop_reason === "refusal") throw new Fault("PROVIDER_REFUSED")
      if (data.stop_reason !== "end_turn" || data.stop_sequence != null || !Array.isArray(data.content)) throw protocol()
      // Current models think by default. Reasoning is private to its author: skip it,
      // never forward it. Any other block (tool calls, tool outputs) is not a vote.
      const blocks: unknown[] = data.content
      return checkedText(blocks.map(block => {
        if (!record(block)) throw protocol()
        if (block.type === "thinking" || block.type === "redacted_thinking") return ""
        if (block.type !== "text" || typeof block.text !== "string") throw protocol()
        return block.text
      }).join(""), key)
    },
  }
}
