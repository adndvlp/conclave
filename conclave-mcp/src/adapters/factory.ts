import type { MemberConfig } from "../config.ts"
import type { Participant } from "../schema.ts"
import { Fault } from "../policy.ts"
import { createParticipant as chatCompletions } from "./openai-compatible.ts"
import { createAnthropicParticipant } from "./anthropic.ts"
import { createGeminiParticipant } from "./gemini.ts"
import type { SecretOrigins } from "./secret-origins.ts"
import type { SecretLookup } from "./profile.ts"

/** Exact configured wire protocol. Never probe endpoints, select another model,
 * infer protocols from labels/hosts, or charge a second provider on failure. */
export function createParticipant(m:MemberConfig, lookup:SecretLookup, grants?:SecretOrigins):Participant {
  switch (m.adapter) {
    case "openai-compatible": return chatCompletions(m,lookup,grants)
    case "anthropic": return createAnthropicParticipant(m,lookup,grants)
    case "gemini": return createGeminiParticipant(m,lookup,grants)
    default: m satisfies never; throw new Fault("INVALID_CONFIG")
  }
}
