import { constants } from "node:fs"
import { open } from "node:fs/promises"
import { isAbsolute } from "node:path"
import { z } from "zod/v4"
import { destination, privateWarning } from "./adapters/endpoint.ts"
import { isSecretRef } from "./adapters/secret-origins.ts"
import { Fault, MAX_DEADLINE_MS, MAX_OUTPUT_TOKENS, MAX_PROVIDER_TIMEOUT_MS, MAX_RESERVED_TOKENS } from "./policy.ts"
import type { PolicyOptions } from "./policy.ts"

export const CONFIG_BYTES = 64 * 1024
const invalid = () => new Fault("INVALID_CONFIG")
const number = (low: number, high: number) => z.number().int().min(low).max(high)
const safeString = (max: number) => z.string().trim().min(1).max(max).regex(/^[^\u0000-\u001f\u007f]+$/u)
const ref = z.string().max(80).refine(isSecretRef)
const common = {
  id: z.string().min(1).max(80).regex(/^[A-Za-z0-9_.:-]+$/),
  name: safeString(60), model: safeString(200), endpoint: z.string().min(1).max(2048),
}
const tokenParameter = z.enum(["max_tokens", "max_completion_tokens"]).optional()
// Covers hidden reasoning plus the visible reply of one turn.
const maxOutputTokens = number(1_024, MAX_OUTPUT_TOKENS).optional()
const base = { rounds: number(2, 4).default(3), maxSubTeams: number(2, 4).default(3) }
const oldMember = z.object({ ...common, tokenParameter, maxOutputTokens, apiKeyEnv: ref.optional() })
const old = z.object({ ...base, members: z.array(oldMember).min(2).max(8) })
const capabilities = z.strictObject({
  reasoning: z.boolean().optional(), vision: z.boolean().optional(), toolCall: z.boolean().optional(),
  structuredOutput: z.boolean().optional(), speed: z.enum(["fast","standard","slow"]).optional(),
})
const profile = {
  ...common, secretRef: ref.optional(),
  allowPrivateNetwork: z.boolean().default(false), contextTokens: number(1, 10_000_000).optional(), maxOutputTokens,
  capabilities: capabilities.optional(),
}
const modernMember = z.discriminatedUnion("adapter", [
  z.strictObject({...profile, adapter:z.literal("openai-compatible"), tokenParameter}),
  z.strictObject({...profile, adapter:z.literal("anthropic")}),
  z.strictObject({...profile, adapter:z.literal("gemini")}),
])
const policy = z.strictObject({
  parallel: number(1, 8).optional(), maxCalls: number(1, 72).optional(), reservedTokens: number(1, MAX_RESERVED_TOKENS).optional(),
  deadlineMs: number(1, MAX_DEADLINE_MS).optional(), providerTimeoutMs: number(1, MAX_PROVIDER_TIMEOUT_MS).optional(), retries: number(0, 1).optional(),
})
const modern = z.strictObject({
  ...base, configVersion: z.literal(2), members: z.array(modernMember).min(2).max(8),
  maxGlobalRounds: number(1, 4).default(2), policy: policy.default({}),
})
export type ConfigWarning = "LEGACY_UNKNOWN_FIELDS" | "LOCAL_OR_PRIVATE_ENDPOINT"
export type MemberConfig = z.infer<typeof modernMember> & { legacy: boolean }
export type OpenAICompatibleConfig = Extract<MemberConfig,{adapter:"openai-compatible"}>
export type AnthropicConfig = Extract<MemberConfig,{adapter:"anthropic"}>
export type GeminiConfig = Extract<MemberConfig,{adapter:"gemini"}>
export type ConclaveConfig = {
  members: MemberConfig[]; rounds: number; maxSubTeams: number; maxGlobalRounds: number
  warnings: ConfigWarning[]; policy: PolicyOptions
}

function record(v: unknown): v is Record<string, unknown> { return v !== null && typeof v === "object" && !Array.isArray(v) }
function inlineCredential(v: Record<string, unknown>) {
  return ["apiKey", "api_key", "authorization", "Authorization", "accessToken", "access_token"].some(k => Object.hasOwn(v, k))
}

export function parseConfig(value: unknown): ConclaveConfig {
  if (!record(value) || inlineCredential(value)) throw invalid()
  const warnings = new Set<ConfigWarning>()
  let result: Omit<ConclaveConfig, "warnings">
  if (Object.hasOwn(value, "configVersion")) {
    const data = modern.safeParse(value)
    if (!data.success) throw invalid()
    const { members, policy, rounds, maxSubTeams, maxGlobalRounds } = data.data
    result = { members: members.map(m => ({...m, legacy:false})), policy, rounds, maxSubTeams, maxGlobalRounds }
  } else {
    const data = old.safeParse(value)
    if (!data.success) throw invalid()
    const rawMembers = value.members as Record<string,unknown>[]
    // These reserved names request a different wire protocol or credential
    // contract. Ignoring them could dispatch a request in the wrong format.
    if (rawMembers.some(m => inlineCredential(m) || Object.hasOwn(m, "secretRef") ||
        (Object.hasOwn(m, "adapter") && m.adapter !== "openai-compatible"))) throw invalid()
    const unknown = (v: Record<string,unknown>, shape: object) => Object.keys(v).some(k => !Object.hasOwn(shape, k))
    if (unknown(value, old.shape) || rawMembers.some(v => unknown(v, oldMember.shape))) warnings.add("LEGACY_UNKNOWN_FIELDS")
    const { members, rounds, maxSubTeams } = data.data
    result = { members: members.map(({ apiKeyEnv, ...m }) => ({
      ...m, adapter:"openai-compatible", secretRef:apiKeyEnv, legacy:true, allowPrivateNetwork:false,
    })), rounds, maxSubTeams, maxGlobalRounds:2, policy:{} }
  }
  const ids = new Set(result.members.map(m => m.id))
  if (ids.size !== result.members.length) throw invalid()
  // The prompt needs part of a declared window; a reply cap that fills it can never work.
  if (result.members.some(m => m.contextTokens !== undefined && m.maxOutputTokens !== undefined && m.maxOutputTokens >= m.contextTokens)) throw invalid()
  // Never silently reassign stable IDs. Qualify equal display labels even in the legacy
  // recommendation (which carries a name but not an ID); reject residual alias collisions.
  const fold = (s: string) => s.toLowerCase()
  const labels = result.members.map(m => fold(m.name))
  for (const m of result.members) {
    if (labels.filter(n => n === fold(m.name)).length > 1) m.name = `${m.name} (${m.id})`
    if (ids.has(m.name) && m.name !== m.id) throw invalid()
    const dest = destination(m.endpoint, m.allowPrivateNetwork)
    if (privateWarning(dest)) warnings.add("LOCAL_OR_PRIVATE_ENDPOINT")
    // OpenAI's own endpoint rejects max_tokens on reasoning models; compatible servers
    // may only know the historical name. An explicit choice always wins.
    if (m.adapter === "openai-compatible") m.tokenParameter ??= dest.url.hostname === "api.openai.com" ? "max_completion_tokens" : "max_tokens"
  }
  if (new Set(result.members.map(m => fold(m.name))).size !== result.members.length) throw invalid()
  return { ...result, warnings:[...warnings] }
}

/** No readFile/stat race or unbounded streams. Open nonblocking (including accidental
 * FIFOs), require a regular file, and count actual bytes even if it grows after fstat. */
export async function loadConfig(path: string | undefined, signal: AbortSignal): Promise<ConclaveConfig> {
  function active() {
    if (signal.aborted) throw signal.reason instanceof Fault ? signal.reason : new Fault("CANCELLED")
  }
  active()
  if (!path || !isAbsolute(path)) throw invalid()
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
      active()
      const st = await file.stat()
      if (!st.isFile() || st.size > CONFIG_BYTES) throw invalid()
      const buf = Buffer.allocUnsafe(CONFIG_BYTES + 1)
      let count = 0
      while (count <= CONFIG_BYTES) {
        active()
        const { bytesRead } = await file.read(buf, count, buf.length - count)
        count += bytesRead
        if (!bytesRead) break
      }
      active()
      if (count > CONFIG_BYTES) throw invalid()
      return parseConfig(JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(buf.subarray(0, count))))
    } finally { await file.close() }
  } catch (e) {
    active()
    throw e instanceof Fault ? e : invalid()
  }
}
