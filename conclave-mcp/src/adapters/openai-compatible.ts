import type { OpenAICompatibleConfig } from "../config.ts"
import type { SecretOrigins } from "./secret-origins.ts"
import type { Participant } from "../schema.ts"
import { Fault } from "../policy.ts"
import { postJson } from "./http-json.ts"
import { assertOutputLimit, checkedText, prepareProfile, tokenCount, type SecretLookup } from "./profile.ts"

const record = (v: unknown): v is Record<string,unknown> => typeof v === "object" && v !== null && !Array.isArray(v)

export function createParticipant(m: OpenAICompatibleConfig, lookupSecret: SecretLookup, grants?: SecretOrigins): Participant {
  const {dest,key,model}=prepareProfile(m,lookupSecret,grants)
  const headers:Record<string,string> = key ? {Authorization:`Bearer ${key}`} : {}
  return {
    model,
    async complete(messages, {signal,maxOutputTokens,onBytes,onUsage}) {
      assertOutputLimit(maxOutputTokens)
      if (!Array.isArray(messages) || !messages.length || messages.some(msg=>!msg || !["system","user","assistant"].includes(msg.role) ||
        typeof msg.content!=="string" || !msg.content.isWellFormed() || Object.keys(msg).some(k=>k!=="role" && k!=="content")))
        throw new Fault("INVALID_INPUT")
      const data = await postJson(dest, {model:m.model, messages, [m.tokenParameter]:maxOutputTokens, stream:false}, headers, signal, onBytes)
      if (!record(data) || !Array.isArray(data.choices) || data.choices.length !== 1) throw new Fault("PROVIDER_PROTOCOL")
      const c:unknown = data.choices[0]
      if (!record(c) || !record(c.message)) throw new Fault("PROVIDER_PROTOCOL")
      // Missing finish_reason is a compatibility exception for unversioned legacy
      // endpoints. Null/length/content_filter/tool_calls/unknown are never valid votes.
      if (c.finish_reason !== "stop" && !(m.legacy && !Object.hasOwn(c,"finish_reason"))) throw new Fault("PROVIDER_PROTOCOL")
      const message = c.message
      if ((message.role !== undefined && message.role !== "assistant") || message.refusal || message.tool_calls || message.function_call) throw new Fault("PROVIDER_PROTOCOL")
      const text=checkedText(message.content,key)
      if (record(data.usage)) {
        const inputTokens = tokenCount(data.usage.prompt_tokens), outputTokens = tokenCount(data.usage.completion_tokens)
        if (inputTokens !== undefined || outputTokens !== undefined) onUsage?.({inputTokens,outputTokens})
      }
      return text
    },
  }
}
