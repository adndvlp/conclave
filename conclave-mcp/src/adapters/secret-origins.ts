import { Fault } from "../policy.ts"
import { destination } from "./endpoint.ts"

const custom = /^CONCLAVE_(?:KEY(?:_[A-Z0-9]+)*|[A-Z0-9]+(?:_[A-Z0-9]+)*_KEY)$/
const vendor = new Map([
  ["OPENAI_API_KEY","https://api.openai.com"],
  ["ANTHROPIC_API_KEY","https://api.anthropic.com"],
  ["GEMINI_API_KEY","https://generativelanguage.googleapis.com"],
  ["DEEPSEEK_API_KEY","https://api.deepseek.com"],
  ["GROQ_API_KEY","https://api.groq.com"],
  ["MISTRAL_API_KEY","https://api.mistral.ai"],
  ["OPENROUTER_API_KEY","https://openrouter.ai"],
  ["XAI_API_KEY","https://api.x.ai"],
])
// Any other provider's usual variable name works too, but like the custom names it goes
// nowhere until the deployment (not the team file) grants it an origin.
const granted = (name:string) => !vendor.has(name) && (custom.test(name) || /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_API_KEY$/.test(name))
export const isSecretRef = (name:string) => typeof name === "string" && name.length <= 80 && (vendor.has(name) || granted(name))
export type SecretOrigins = ReadonlyMap<string,ReadonlySet<string>>
const bad = (reason="must be a JSON object such as {\"CONCLAVE_KEY_A\":\"https://api.example.com\"}") =>
  new Fault("INVALID_CONFIG",{detail:`CONCLAVE_SECRET_ORIGINS ${reason}`})

/** Separate deployment policy, NOT a member of the mutable team JSON. Values are
 * exact origins, never glob/prefixes. Vendor credential bindings cannot be changed. */
export function parseSecretOrigins(value: string | undefined): SecretOrigins {
  const grants = new Map<string,Set<string>>(), exact = "must list exact origins: scheme and host, without path or wildcard"
  if (value === undefined) return grants
  if (typeof value !== "string" || Buffer.byteLength(value,"utf8") > 16 * 1024) throw bad()
  let data: unknown
  try { data = JSON.parse(value) } catch { throw bad() }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length > 16) throw bad()
  for (const [name,raw] of Object.entries(data)) {
    if (!isSecretRef(name) || !granted(name)) throw bad("names a variable that cannot be granted; use CONCLAVE_KEY_* or *_API_KEY, and not a built-in provider key")
    const list = typeof raw === "string" ? [raw] : raw
    if (!Array.isArray(list) || !list.length || list.length > 4) throw bad("needs from 1 to 4 origins for each name")
    const origins = new Set<string>()
    for (const origin of list) {
      if (typeof origin !== "string" || !/^https?:\/\/[^/\\*?#]+\/?$/i.test(origin)) throw bad(exact)
      const u = destination(origin,true,"CONCLAVE_SECRET_ORIGINS").url
      if (u.pathname !== "/" || u.hostname.includes("*")) throw bad(exact)
      origins.add(u.origin)
    }
    grants.set(name,origins)
  }
  return grants
}

/** Why this key must not travel to this origin, or null. */
export function secretOriginProblem(ref:string, origin:string, grants?:SecretOrigins) {
  if (!isSecretRef(ref)) return "secretRef is not an accepted variable name"
  if (vendor.has(ref)) return vendor.get(ref) === origin ? null : "secretRef is a built-in provider key and endpoint is not that provider; use CONCLAVE_KEY_* instead"
  return grants?.get(ref)?.has(origin) ? null : "CONCLAVE_SECRET_ORIGINS does not allow this key for the origin of its endpoint"
}
