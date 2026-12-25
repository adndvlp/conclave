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
      const data = await postJson(dest, {model:m.model, messages, [m.tokenParameter ?? "max_tokens"]:maxOutputTokens, stream:false}, headers, signal, onBytes)
      if (!record(data)) throw new Fault("PROVIDER_PROTOCOL")
      // A truncated or refused reply was still generated: report its usage first.
      if (record(data.usage)) {
        const inputTokens = tokenCount(data.usage.prompt_tokens), outputTokens = tokenCount(data.usage.completion_tokens)
        if (inputTokens !== undefined || outputTokens !== undefined) onUsage?.({inputTokens,outputTokens})
      }
      if (!Array.isArray(data.choices) || data.choices.length !== 1) throw new Fault("PROVIDER_PROTOCOL")
      const c:unknown = data.choices[0]
      if (!record(c) || !record(c.message)) throw new Fault("PROVIDER_PROTOCOL")
      const message = c.message
      if (c.finish_reason === "length") throw new Fault("PROVIDER_TRUNCATED")
      if (c.finish_reason === "content_filter" || message.refusal) throw new Fault("PROVIDER_REFUSED")
      // Missing finish_reason is a compatibility exception for unversioned legacy
      // endpoints. Null/tool_calls/unknown are never valid votes.
      if (c.finish_reason !== "stop" && !(m.legacy && !Object.hasOwn(c,"finish_reason"))) throw new Fault("PROVIDER_PROTOCOL")
      // Some compatible servers always send an empty tool_calls list; only a real call is not a vote.
      const called = Array.isArray(message.tool_calls) ? message.tool_calls.length > 0 : message.tool_calls != null
      if ((message.role !== undefined && message.role !== "assistant") || called || message.function_call) throw new Fault("PROVIDER_PROTOCOL")
      // Separate reasoning fields are never read. Servers without a reasoning parser
      // put it inline before the answer: drop that private block too.
      const {content} = message
      return checkedText(typeof content === "string" ? content.replace(/^\s*<think>[\s\S]*?<\/think>/, "") : content,key)
    },
  }
}
