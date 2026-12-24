/** Shared security/limits; adapters own their wire format, never their authority. */
import type { MemberConfig } from "../config.ts"
import type { Model } from "../schema.ts"
import { declaredCapabilities } from "../domain/descriptor.ts"
import { DEFAULT_OUTPUT_TOKENS, Fault, MAX_OUTPUT_TOKENS } from "../policy.ts"
import { destination } from "./endpoint.ts"
import { checkSecretOrigin, type SecretOrigins } from "./secret-origins.ts"

export type SecretLookup = (name:string)=>string|undefined
export function prepareProfile(m:MemberConfig, lookupSecret:SecretLookup, grants?:SecretOrigins) {
  const dest=destination(m.endpoint,m.allowPrivateNetwork)
  // A native format must not relabel a different vendor's built-in key. The
  // historical Chat-compatible profile still works on opted-in compatible services.
  if (m.secretRef !== undefined) {
    if (m.adapter!=="openai-compatible" && !m.secretRef.startsWith("CONCLAVE_") &&
        m.secretRef!==(m.adapter==="anthropic"?"ANTHROPIC_API_KEY":"GEMINI_API_KEY")) throw new Fault("INVALID_CONFIG")
    checkSecretOrigin(m.secretRef, dest.url.origin, grants)
  }
  const key=m.secretRef ? lookupSecret(m.secretRef) : undefined
  if(m.secretRef && (!key || key.length>4096 || !/^[\x21-\x7e]+$/.test(key))) throw new Fault("INVALID_CONFIG")
  const capabilities=declaredCapabilities(m.capabilities)
  // An unversioned endpoint may be a small local server that rejects large caps.
  // A declared reasoning model needs room to think before it writes its ballot.
  const cap=m.maxOutputTokens ?? Math.min(m.contextTokens ? Math.max(1,Math.floor(m.contextTokens/2)) : Infinity,
    m.legacy ? 4_096 : m.capabilities?.reasoning ? 16_384 : DEFAULT_OUTPUT_TOKENS)
  const model:Model={
    id:m.id,name:m.name,providerID:dest.url.hostname,adapter:m.adapter,providerModelId:m.model,
    limit:{...(m.contextTokens?{context:m.contextTokens}:{}),output:cap},...(capabilities?{capabilities}:{}),
  }
  return {dest,key,model}
}

export function assertOutputLimit(value:number) {
  if(!Number.isSafeInteger(value) || value<1 || value>MAX_OUTPUT_TOKENS) throw new Fault("INVALID_INPUT")
}
export function tokenCount(n:unknown):number|undefined {
  return typeof n==="number" && Number.isSafeInteger(n) && n>=0 && n<=1_000_000_000?n:undefined
}

// Not general DLP: refuse an exact echo of this member's key before a response
// reaches another voter. Short placeholder credentials match on token boundaries.
function echoes(text:string,key:string) {
  if (key.length>=8) return text.includes(key)
  const word=(v:string|undefined)=>v!==undefined && /[A-Za-z0-9_]/.test(v)
  for(let i=text.indexOf(key);i!==-1;i=text.indexOf(key,i+1))
    if(!word(text[i-1]) && !word(text[i+key.length])) return true
  return false
}
export function checkedText(value:unknown,key:string|undefined):string {
  if(typeof value!=="string" || !value.trim() || !value.isWellFormed()) throw new Fault("PROVIDER_PROTOCOL")
  if(value.length>8000 || Buffer.byteLength(value,"utf8")>16_000) throw new Fault("RESPONSE_LIMIT")
  if(key && echoes(value,key)) throw new Fault("PROVIDER_PROTOCOL")
  return value
}
