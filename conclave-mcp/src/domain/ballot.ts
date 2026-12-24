/** Pure flat debate decisions. No host, provider, filesystem or transport dependency. */
export type Actor = { id: string; name: string }
export type Proposal = { id: string; actorId: string; text: string; round: number }
export type Ratification = { actorId: string; proposalId: string; kind: "own" | "external"; evidence: string }
export type FlatSignal =
  | { type: "PROPOSE"; text: string }
  | { type: "PASS" }
  | { type: "LEAD" | "SUPPORT" | "ALIGN"; proposalId: string; reason: string }
  | { type: "QUESTION" | "BUILD" | "CHALLENGE" | "SYNTHESIZE" | "EXTEND"; reason: string }
export type Turn = { actorId: string; signal: FlatSignal | null; error?: string }
export type Candidate = {
  participantId: string; displayName: string; proposalId: string; proposal: string
  rationale: string; confidence: "provisional" | "quorum"
}
export type BallotRound = { round: number; quorum: number; electorate: string[]; votes: Ratification[] }
export type Coverage = "complete" | "partial" | "failed"
export type Decision = "consensus" | "best_effort" | "none"
export type StopReason = "budget_exhausted" | "deadline" | "quorum" | "round_limit" | "no_eligible" | "failed"

const signature = /^(?:CONCLAVE_SIGNAL\b|(?:PROPOSE|QUESTION|BUILD|CHALLENGE|SYNTHESIZE|EXTEND|PASS|SUPPORT|ALIGN|LEAD|BROADCAST|BREAK)(?::|$))/
const bounded = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max
const keys = (v: object, wanted: string[]) =>
  Object.keys(v).length === wanted.length && wanted.every(k => Object.hasOwn(v, k))
export const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

function decode(v: unknown, round: number): FlatSignal | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null
  const s = v as Record<string, unknown>
  switch (s.type) {
    case "PASS": return keys(s, ["type"]) ? { type: "PASS" } : null
    case "PROPOSE":
      return keys(s, ["type","text"]) && bounded(s.text, 2000) ? { type: s.type, text: s.text.trim() } : null
    case "LEAD": case "SUPPORT": case "ALIGN":
      return round > 1 && keys(s, ["type","proposalId","reason"]) && bounded(s.proposalId,128) && bounded(s.reason,1000)
        ? { type:s.type, proposalId:s.proposalId, reason:s.reason.trim() } : null
    case "QUESTION": case "BUILD": case "CHALLENGE": case "SYNTHESIZE": case "EXTEND":
      return (s.type === "QUESTION" ? round === 1 : round > 1) && keys(s, ["type","reason"]) && bounded(s.reason,1000)
        ? {type:s.type, reason:s.reason.trim()} : null
    default: return null
  }
}

/** One directive, at the end. A legacy target resolves only against the immutable
 * prior snapshot, never against same-round arrivals or ambiguous name fragments. */
export function readBallot(text: string, round: number, actorId: string, roster: readonly Actor[],
  visible: readonly Proposal[]): FlatSignal | null {
  const lines = text.trim().split(/\r?\n/).map(l => l.trim().replace(/^\*+|\*+$|^_+|_+$/g,"").trim())
  const line = lines.at(-1) ?? ""
  if (!signature.test(line) || lines.slice(0,-1).some(l => signature.test(l))) return null
  let signal: FlatSignal | null
  const prefix = "CONCLAVE_SIGNAL "
  if (line.startsWith(prefix)) {
    try { signal = decode(JSON.parse(line.slice(prefix.length)), round) } catch { return null }
  } else {
    const colon = line.indexOf(":")
    const kind = colon === -1 ? line : line.slice(0,colon)
    const data = colon === -1 ? "" : line.slice(colon+1).trim()
    if (kind === "PASS") return line === "PASS" ? {type:"PASS"} : null
    if (kind === "PROPOSE") return decode({type:kind,text:data}, round)
    if (kind !== "LEAD" && kind !== "SUPPORT" && kind !== "ALIGN") return decode({type:kind,reason:data}, round)
    let targetId = actorId
    let reason = data
    if (kind !== "LEAD") {
      // Colons may occur in both legacy IDs and the free-text reason. Never
      // prefer the shortest/longest alias: reject multiple valid parses.
      const candidates = roster.flatMap(m => [...new Set([m.id,m.name])]
        .filter(alias => data.startsWith(alias + ":"))
        .map(alias => ({id:m.id, reason:data.slice(alias.length+1).trim()})))
      if (candidates.length !== 1) return null
      targetId = candidates[0].id
      reason = candidates[0].reason
    }
    const matches = visible.filter(p => p.actorId === targetId)
    if (matches.length !== 1) return null
    signal = decode({type:kind,proposalId:matches[0].id,reason}, round)
  }
  if (signal && "proposalId" in signal) {
    const owner = visible.find(p => p.id === signal.proposalId)?.actorId
    if (!owner || (owner === actorId) !== (signal.type === "LEAD")) return null
  }
  return signal
}

export function resolveRound(roster: readonly Actor[], previous: readonly Proposal[], turns: readonly Turn[],
  round: number, allowConsensus: boolean) {
  const actors = [...roster].sort((a,b) => compareId(a.id,b.id))
  const electorate = actors.map(a=>a.id)
  const quorum = Math.floor(actors.length / 2) + 1
  const proposals = [...previous]
  const eligible = new Set<string>()
  const votes: Ratification[] = []
  for (const {id} of actors) {
    const inputs = turns.filter(t=>t.actorId===id)
    if (inputs.length !== 1 || inputs[0].error !== undefined || !inputs[0].signal) continue
    const s = inputs[0].signal
    if ("proposalId" in s) {
      const target = previous.find(p => p.id === s.proposalId)
      if (!target || (target.actorId === id) !== (s.type === "LEAD")) continue
    }
    eligible.add(id)
    if (s.type === "PROPOSE") {
      const p = {id:`${id}:${round}:1`,actorId:id,text:s.text,round}
      proposals.push(p)
      votes.push({actorId:id, proposalId:p.id, kind:"own", evidence:s.text})
    } else if ("proposalId" in s) {
      votes.push({actorId:id, proposalId:s.proposalId, kind:s.type==="LEAD"?"own":"external", evidence:s.reason})
    }
  }
  const ranking = proposals.filter(p=>eligible.has(p.actorId)).map(p=>{
    const supporters = votes.filter(v=>v.proposalId===p.id)
    const external = supporters.filter(v=>v.kind==="external").length
    const consensus = allowConsensus && external>0 && supporters.length>=quorum
    return {p, supporters, consensus, score:external+supporters.length}
  }).sort((a,b)=>Number(b.consensus)-Number(a.consensus) || b.score-a.score || compareId(a.p.id,b.p.id))
  const first = ranking[0]
  const decision: Decision = !first ? "none" : first.consensus ? "consensus" : "best_effort"
  const tied = !!first && !first.consensus && ranking.some((v,i)=>i>0 && v.score===first.score)
  const recommendation: Candidate | null = first ? {
    participantId:first.p.actorId, displayName:actors.find(a=>a.id===first.p.actorId)!.name,
    proposalId:first.p.id, proposal:first.p.text, confidence:first.consensus?"quorum":"provisional",
    rationale:`${first.supporters.length}/${actors.length} distinct ratifications in round ${round}; quorum ${quorum}.${tied?" Tied; stable proposal ID tie-break.":""}`,
  } : null
  return {proposals, decision, recommendation, tied, answered:eligible.size,
    external:first ? first.score - first.supporters.length : 0, support:first?.supporters.length ?? 0, orderedIds:[...new Set(ranking.map(r=>r.p.actorId))],
    ballots:{round, quorum, electorate, votes} satisfies BallotRound}
}

type Resolution = ReturnType<typeof resolveRound>
/** Votes never add up across rounds, but a failed or empty later round must not erase
 * a better supported recommendation. It is displaced by a consensus, or by a round that
 * a quorum answered and whose leading plan does not lose its only outside support. */
export function strongest(standing: Resolution, next: Resolution): Resolution {
  if (!standing.recommendation || next.decision === "consensus") return next
  if (!next.recommendation || next.answered < next.ballots.quorum) return standing
  return next.external > 0 || (standing.external === 0 && next.support > 0) ? next : standing
}
