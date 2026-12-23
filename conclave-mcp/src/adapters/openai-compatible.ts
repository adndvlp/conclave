import type { MemberConfig } from "../config.ts"
import { checkSecretOrigin, type SecretOrigins } from "./secret-origins.ts"
import type { Participant } from "../schema.ts"
import { Fault } from "../policy.ts"
import { destination } from "./endpoint.ts"
import { postJson } from "./http-json.ts"

const record = (v: unknown): v is Record<string,unknown> => typeof v === "object" && v !== null && !Array.isArray(v)
const count = (v: unknown):number|undefined => typeof v === "number" && Number.isSafeInteger(v) && v >= 0 && v <= 1_000_000_000 ? v : undefined

// Block a direct echo of this adapter's bearer before it enters a transcript
// or another participant's prompt. For short local placeholders, match whole
// tokens, not arbitrary syllables of innocent words. This is not general DLP.
function echoesCredential(text:string,key:string) {
  if(key.length>=8) return text.includes(key)
  const word = (v:string|undefined) => v!==undefined && /[A-Za-z0-9_]/.test(v)
  for(let i=text.indexOf(key);i!==-1;i=text.indexOf(key,i+1))
    if(!word(text[i-1]) && !word(text[i+key.length])) return true
  return false
}

export function createParticipant(m: MemberConfig, lookupSecret: (name:string)=>string|undefined, grants?: SecretOrigins): Participant {
  const dest = destination(m.endpoint,m.allowPrivateNetwork)
  // Only the validated reference from this member may be read, never the whole environment.
  if (m.secretRef !== undefined) checkSecretOrigin(m.secretRef, dest.url.origin, grants)
  const key = m.secretRef ? lookupSecret(m.secretRef) : undefined
  if (m.secretRef && (!key || key.length > 4096 || !/^[\x21-\x7e]+$/.test(key))) throw new Fault("INVALID_CONFIG")
  const headers:Record<string,string> = key ? {Authorization:`Bearer ${key}`} : {}
  const capabilities = m.capabilities && Object.fromEntries(Object.entries(m.capabilities).filter((kv): kv is [string, boolean] => typeof kv[1] === "boolean"))
  return {
    model:{
      id:m.id, name:m.name, providerID:dest.url.hostname,
      ...(m.contextTokens ? {limit:{context:m.contextTokens}} : {}), ...(capabilities ? {capabilities} : {}),
    },
    async complete(messages, {signal,maxOutputTokens,onBytes,onUsage}) {
      if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 65_536) throw new Fault("INVALID_INPUT")
      const data = await postJson(dest, {model:m.model, messages, [m.tokenParameter]:maxOutputTokens, stream:false}, headers, signal, onBytes)
      if (!record(data) || !Array.isArray(data.choices) || data.choices.length !== 1) throw new Fault("PROVIDER_PROTOCOL")
      const c:unknown = data.choices[0]
      if (!record(c) || !record(c.message)) throw new Fault("PROVIDER_PROTOCOL")
      // Missing finish_reason is a compatibility exception for unversioned legacy
      // endpoints. Null/length/content_filter/tool_calls/unknown are never valid votes.
      if (c.finish_reason !== "stop" && !(m.legacy && !Object.hasOwn(c,"finish_reason"))) throw new Fault("PROVIDER_PROTOCOL")
      const message = c.message
      if ((message.role !== undefined && message.role !== "assistant") || message.refusal || message.tool_calls || message.function_call) throw new Fault("PROVIDER_PROTOCOL")
      const text = message.content
      if (typeof text !== "string" || !text.trim() || !text.isWellFormed()) throw new Fault("PROVIDER_PROTOCOL")
      if (text.length > 8000 || Buffer.byteLength(text, "utf8") > 16_000) throw new Fault("RESPONSE_LIMIT")
      if (key && echoesCredential(text,key)) throw new Fault("PROVIDER_PROTOCOL")
      if (record(data.usage)) {
        const inputTokens = count(data.usage.prompt_tokens), outputTokens = count(data.usage.completion_tokens)
        if (inputTokens !== undefined || outputTokens !== undefined) onUsage?.({inputTokens,outputTokens})
      }
      return text
    },
  }
}
