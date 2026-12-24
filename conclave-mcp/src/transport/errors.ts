/** Text of public errors. Everything here is a constant, a declared participant ID, an
 * HTTP status or a Fault.detail (field path plus constant reason). */
import type { ErrorCode } from "../policy.ts"

const CAUSES: Partial<Record<ErrorCode, string>> = {
  PROVIDER_AUTH: "the provider rejected the key; check its value and permissions",
  PROVIDER_RATE_LIMIT: "the provider's rate limit or quota is used up",
  PROVIDER_UNAVAILABLE: "the provider is temporarily unavailable",
  PROVIDER_HTTP: "the provider rejected the request; check model, endpoint, tokenParameter and maxOutputTokens",
  PROVIDER_NETWORK: "there was no connection to the endpoint",
  PROVIDER_PROTOCOL: "the reply is not what the adapter expects; check adapter and endpoint",
  PROVIDER_TIMEOUT: "there was no reply within policy.providerTimeoutMs",
  PROVIDER_TRUNCATED: "the reply did not fit in maxOutputTokens, which also covers reasoning",
  PROVIDER_REFUSED: "the model declined to answer",
  RESPONSE_LIMIT: "the reply was too long",
  CONTEXT_LIMIT: "the request does not fit in contextTokens",
  INVALID_SIGNAL: "the reply did not end in a valid directive",
}

/** The last failure of each participant, grouped by cause. */
export function providersFailed(failures: readonly { participantId: string; code: ErrorCode; status?: number }[]) {
  const last = new Map(failures.map(f => [f.participantId, `${f.code}${f.status === undefined ? "" : ` (HTTP ${f.status})`}${CAUSES[f.code] ? `, ${CAUSES[f.code]}` : ""}`]))
  const causes = [...new Set(last.values())].map(cause =>
    `${[...last].flatMap(([id, c]) => c === cause ? [id] : []).join(", ")}: ${cause}.`)
  return ["No participant could complete the deliberation.", ...causes].join(" ")
}

export function requestFailed(code: ErrorCode, detail?: string) {
  if (code === "INVALID_CONFIG") return `The Conclave configuration is not valid${detail ? `: ${detail}` : ""}.`
  if (code === "DEADLINE") return "The time limit (policy.deadlineMs) ended before there was anything to recommend."
  if (code === "CANCELLED") return "The request was cancelled."
  return "Conclave could not complete the request."
}
