import type { AnthropicConfig } from "../config.ts"
import { Fault } from "../policy.ts"
import type { ModelMessage, Participant } from "../schema.ts"
import { destination } from "./endpoint.ts"
import { postJson } from "./http-json.ts"
import { assertOutputLimit, checkedText, prepareProfile, tokenCount } from "./profile.ts"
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
  const url = destination(m.endpoint, m.allowPrivateNetwork).url
  if (url.pathname !== "/v1/messages" || (url.origin === "https://api.anthropic.com" && !m.secretRef))
    throw new Fault("INVALID_CONFIG")
  const { dest, key, model } = prepareProfile(m, lookupSecret, grants)
  const headers: Record<string, string> = { "anthropic-version": "2026-10-21" }
  if (key) headers["x-api-key"] = key
  return {
    model,
    async complete(input, { signal, maxOutputTokens, onBytes, onUsage }) {
      assertOutputLimit(maxOutputTokens)
      const body = { model: m.model, ...turns(input), max_tokens: maxOutputTokens, stream: false }
      const data = await postJson(dest, body, headers, signal, onBytes)
      if (!record(data) || data.type !== "message" || data.role !== "assistant" || data.stop_reason !== "end_turn" ||
          data.stop_sequence != null || !Array.isArray(data.content) || !data.content.length)
        throw protocol()
      // Work with complete text blocks only. Do not silently discard thinking,
      // tool calls, tool outputs or a refusal and accept the rest as a vote.
      const pieces: string[] = []
      for (const block of data.content) {
        if (!record(block) || block.type !== "text" || typeof block.text !== "string") throw protocol()
        pieces.push(block.text)
      }
      const text = checkedText(pieces.join(""), key)
      if (record(data.usage)) {
        const inputTokens = observedInput(data.usage), outputTokens = tokenCount(data.usage.output_tokens)
        if (inputTokens !== undefined || outputTokens !== undefined) onUsage?.({ inputTokens, outputTokens })
      }
      return text
    },
  }
}
