export type ModelMessage = { role: "system" | "user" | "assistant"; content: string }
export type ModelCapabilities = Partial<Record<"reasoning"|"vision"|"toolCall"|"structuredOutput",boolean>> & {
  speed?: "fast" | "standard" | "slow"
}
export type Model = {
  id: string
  name: string
  providerID: string
  adapter?: "openai-compatible" | "anthropic" | "gemini"
  providerModelId?: string
  limit?: { context?: number; output?: number }
  capabilities?: ModelCapabilities
}
export type Participant = {
  model: Model
  complete(messages: ModelMessage[], options: { signal: AbortSignal; maxOutputTokens: number; onBytes?: (n:number)=>void; onUsage?: (usage:{inputTokens?:number;outputTokens?:number})=>void }): Promise<string>
}

export type SubTeamStatus = "working" | "done" | "blocked"

export type SubTeam = {
  id: string
  name: string
  focus: string
  memberIDs: string[]
  thread: string
  rounds: number
  status: SubTeamStatus
  crossTeamMessages: CrossTeamMessage[]
}

export type CrossTeamMessage = {
  fromTeam: string
  message: string
  globalRound: number
}
