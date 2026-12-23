import { Fault } from "../policy.ts"
import { destination } from "./endpoint.ts"

const custom = /^CONCLAVE_(?:KEY(?:_[A-Z0-9]+)*|[A-Z0-9]+(?:_[A-Z0-9]+)*_KEY)$/
const vendor = new Map([
  ["OPENAI_API_KEY","https://api.openai.com"],
  ["ANTHROPIC_API_KEY","https://api.anthropic.com"],
  ["GEMINI_API_KEY","https://generativelanguage.googleapis.com"],
])
export const isSecretRef = (name:string) => typeof name === "string" && name.length <= 80 && (custom.test(name) || vendor.has(name))
export type SecretOrigins = ReadonlyMap<string,ReadonlySet<string>>
const bad = () => new Fault("INVALID_CONFIG")

/** Separate deployment policy, NOT a member of the mutable team JSON. Values are
 * exact origins, never glob/prefixes. Vendor credential bindings cannot be changed. */
export function parseSecretOrigins(value: string | undefined): SecretOrigins {
  const grants = new Map<string,Set<string>>()
  if (value === undefined) return grants
  if (typeof value !== "string" || Buffer.byteLength(value,"utf8") > 16 * 1024) throw bad()
  let data: unknown
  try { data = JSON.parse(value) } catch { throw bad() }
  if (!data || typeof data !== "object" || Array.isArray(data) || Object.keys(data).length > 16) throw bad()
  for (const [name,raw] of Object.entries(data)) {
    if (!isSecretRef(name) || !custom.test(name)) throw bad()
    const list = typeof raw === "string" ? [raw] : raw
    if (!Array.isArray(list) || !list.length || list.length > 4) throw bad()
    const origins = new Set<string>()
    for (const origin of list) {
      if (typeof origin !== "string" || !/^https?:\/\/[^/\\*?#]+\/?$/i.test(origin)) throw bad()
      const u = destination(origin,true).url
      if (u.pathname !== "/" || u.hostname.includes("*")) throw bad()
      origins.add(u.origin)
    }
    grants.set(name,origins)
  }
  return grants
}

export function checkSecretOrigin(ref:string, origin:string, grants?:SecretOrigins) {
  const fixed = vendor.get(ref)
  if (!isSecretRef(ref) || (fixed ? fixed !== origin : !grants?.get(ref)?.has(origin))) throw bad()
}
