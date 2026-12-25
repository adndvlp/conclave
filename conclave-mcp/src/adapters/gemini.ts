import type { GeminiConfig } from "../config.ts"
import { Fault } from "../policy.ts"
import type { ModelMessage, Participant } from "../schema.ts"
import { destination } from "./endpoint.ts"
import { postJson } from "./http-json.ts"
import { assertOutputLimit, checkedText, memberFault, prepareProfile, tokenCount } from "./profile.ts"
import type { SecretOrigins } from "./secret-origins.ts"

// Text-only, non-streaming Gemini Developer API. This is not Vertex AI, the
// Interactions API or a Gemini CLI bridge. No ambient auth, tools or media.
const record = (v: unknown): v is Record<string,unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
const protocol = () => new Fault("PROVIDER_PROTOCOL")
const refused = () => new Fault("PROVIDER_REFUSED")
const blocked = new Set(["SAFETY","RECITATION","BLOCKLIST","PROHIBITED_CONTENT","SPII","IMAGE_SAFETY"])
const input = () => new Fault("INVALID_INPUT")

function validateResource(m: GeminiConfig) {
  // Compare the raw path, not just URL.pathname: URL normalization must not
  // silently turn a different path into the configured model resource.
  if (m.adapter !== "gemini" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,199}$/.test(m.model)) throw memberFault(m,"model is not a valid name for this adapter")
  const path = /^https?:\/\/[^/?#]+(\/[^?#]*)$/i.exec(m.endpoint)?.[1]
  if (!["v1beta","v1"].some(v => path === `/${v}/models/${m.model}:generateContent`))
    throw memberFault(m,"endpoint path must be /v1beta/models/<model>:generateContent with the same model")
  const url=destination(m.endpoint,m.allowPrivateNetwork,`member ${m.id}: endpoint`).url
  if (url.hostname.replace(/\.$/,"")==="generativelanguage.googleapis.com" && !m.secretRef) throw memberFault(m,"secretRef is required for this endpoint")
}

function encodeMessages(messages: ModelMessage[], maxOutputTokens: number) {
  assertOutputLimit(maxOutputTokens)
  if (!Array.isArray(messages) || !messages.length || messages.length > 64) throw input()
  let systemInstruction: {parts:{text:string}[]} | undefined
  const contents: {role:"user"|"model";parts:{text:string}[]}[]=[]
  for (const [i,m] of messages.entries()) {
    if (!m || typeof m.content!=="string" || !m.content.trim() || !m.content.isWellFormed()) throw input()
    const parts=[{text:m.content}]
    if (i===0 && m.role==="system") { systemInstruction={parts}; continue }
    if (m.role!=="user" && m.role!=="assistant") throw input()
    const role=m.role==="user"?"user":"model"
    if (role!==(contents.length%2===0?"user":"model")) throw input()
    contents.push({role,parts})
  }
  if (contents.at(-1)?.role!=="user") throw input()
  // Use the single-candidate default; some model families do not support an
  // explicit candidate count. Still reject zero or multiple returned candidates.
  return { ...(systemInstruction ? {systemInstruction}:{}), contents, generationConfig:{maxOutputTokens} }
}

function checkSafety(ratings:unknown) {
  if (ratings===undefined) return
  if (!Array.isArray(ratings) || ratings.some(r=>!record(r) || (r.blocked!==undefined && typeof r.blocked!=="boolean"))) throw protocol()
  if (ratings.some(r=>r.blocked)) throw refused()
}

function readCandidate(response:unknown,key:string|undefined) {
  if (!record(response) || Object.hasOwn(response,"error")) throw protocol()
  if (response.promptFeedback!==undefined) {
    const f=response.promptFeedback
    if (!record(f)) throw protocol()
    // A blocked prompt has no candidates at all: classify it before counting them.
    if ((f.blockReason!==undefined && f.blockReason!=="BLOCK_REASON_UNSPECIFIED") || f.blockReasonMessage) throw refused()
    checkSafety(f.safetyRatings)
  }
  if (!Array.isArray(response.candidates) || response.candidates.length!==1) throw protocol()
  const c:unknown=response.candidates[0]
  // Thinking can consume the whole cap and leave a candidate without content.
  if (record(c) && c.finishReason==="MAX_TOKENS") throw new Fault("PROVIDER_TRUNCATED")
  if (record(c) && typeof c.finishReason==="string" && blocked.has(c.finishReason)) throw refused()
  if (!record(c) || c.finishReason!=="STOP" || (c.index!==undefined && c.index!==0) ||
      !record(c.content) || c.content.role!=="model" || !Array.isArray(c.content.parts) || !c.content.parts.length) throw protocol()
  checkSafety(c.safetyRatings)
  const visible:string[]=[]
  for (const part of c.content.parts) {
    // Part is a union. Reject even a text+functionCall hybrid. Opaque
    // signatures and non-visible thought text are never sent to other actors.
    if (!record(part) || Object.keys(part).some(k=>!["text","thought","thoughtSignature"].includes(k)) ||
        typeof part.text!=="string" || !part.text.isWellFormed() ||
        (part.thought!==undefined && typeof part.thought!=="boolean") ||
        (part.thoughtSignature!==undefined && typeof part.thoughtSignature!=="string")) throw protocol()
    if (part.thought!==true) visible.push(part.text)
  }
  return checkedText(visible.join(""),key)
}

export function createGeminiParticipant(m: GeminiConfig, lookupSecret:(name:string)=>string|undefined,
  grants?:SecretOrigins): Participant {
  validateResource(m) // Before looking up any secret, require the requested operation/model.
  const {dest,key,model}=prepareProfile(m,lookupSecret,grants)
  const headers:Record<string,string>=key?{"x-goog-api-key":key}:{}
  return {
    model,
    async complete(messages,{signal,maxOutputTokens,onBytes,onUsage}) {
      const request=encodeMessages(messages,maxOutputTokens)
      const response=await postJson(dest,request,headers,signal,onBytes)
      // A truncated or refused reply was still generated: report its usage first.
      if (record(response) && record(response.usageMetadata)) {
        const u=response.usageMetadata
        const inputTokens=tokenCount(u.promptTokenCount), visible=tokenCount(u.candidatesTokenCount)
        const thoughts=u.thoughtsTokenCount===undefined?0:tokenCount(u.thoughtsTokenCount)
        // These are observations, not reservations or a promise of exact billing.
        const outputTokens=visible===undefined || thoughts===undefined ? undefined : tokenCount(visible+thoughts)
        if (inputTokens!==undefined || outputTokens!==undefined) onUsage?.({inputTokens,outputTokens})
      }
      return readCandidate(response,key)
    },
  }
}
