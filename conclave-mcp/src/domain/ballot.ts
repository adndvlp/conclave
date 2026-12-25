import { bounded, exactKeys as keys, readDirective } from "./signal.ts"

/** Pure flat debate decisions. No host, provider, filesystem or transport dependency. */
export type Actor = { id: string; name: string }
export type Proposal = { id: string; actorId: string; text: string; round: number }
/** `reason` is absent when the vote is the act of proposing that plan. */
export type Ratification = { actorId: string; proposalId: string; kind: "own" | "external"; reason?: string }
export type FlatSignal =
  | { type: "PROPOSE"; text: string }
  | { type: "PASS" }
  | { type: "LEAD" | "SUPPORT" | "ALIGN"; proposalId: string; reason: string }
  | { type: NoteKind; reason: string; proposalId?: string }
export type NoteKind = "QUESTION" | "BUILD" | "CHALLENGE" | "SYNTHESIZE" | "EXTEND"
/** What a member said without voting. It never decides, and it is never hidden. */
export type Note = { actorId: string; round: number; kind: NoteKind | "BROADCAST"; text: string; proposalId?: string }
export type Turn = { actorId: string; signal: FlatSignal | null; error?: string }
export type Candidate = {
  participantId: string; displayName: string; proposalId: string; proposal: string
  rationale: string; confidence: "provisional" | "quorum"
}
export type BallotRound = { round: number; quorum: number; electorate: string[]; votes: Ratification[] }
export type Coverage = "complete" | "partial" | "failed"
export type Decision = "consensus" | "best_effort" | "none"
export type StopReason = "budget_exhausted" | "deadline" | "quorum" | "round_limit" | "no_eligible" | "failed"

// Prompts ask for less (see prompts.ts): a slightly long plan is not worth losing a vote.
const PLAN_LIMIT = 4000, REASON_LIMIT = 1000
/** Shorten for display only; never splits a character and always says so. */
export const clip = (s: string, max: number) => s.length <= max ? s : [...s.slice(0, max - 1)].slice(0, -1).join("") + "…"
/** Fixed electorate: members that fail still count in the denominator. */
export const majority = (members: number) => Math.floor(members / 2) + 1
export const compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

function decode(s: Record<string, unknown>, round: number): FlatSignal | null {
  switch (s.type) {
    case "PASS": return keys(s, ["type"], ["reason"]) ? { type: "PASS" } : null
    case "PROPOSE":
      return keys(s, ["type","text"]) && bounded(s.text, PLAN_LIMIT) ? { type: s.type, text: s.text.trim() } : null
    case "LEAD": case "SUPPORT": case "ALIGN":
      return round > 1 && keys(s, ["type","proposalId","reason"]) && bounded(s.proposalId,128) && bounded(s.reason,REASON_LIMIT)
        ? { type:s.type, proposalId:s.proposalId, reason:s.reason.trim() } : null
    case "QUESTION": case "BUILD": case "CHALLENGE": case "SYNTHESIZE": case "EXTEND":
      return (s.type === "QUESTION" ? round === 1 : round > 1) && bounded(s.reason,REASON_LIMIT) &&
        keys(s, ["type","reason"], s.type === "BUILD" || s.type === "CHALLENGE" ? ["proposalId"] : []) &&
        (s.proposalId === undefined || bounded(s.proposalId,128))
        ? {type:s.type, reason:s.reason.trim(), ...(s.proposalId === undefined ? {} : {proposalId:s.proposalId})} : null
    default: return null
  }
}

type Vote = Extract<FlatSignal, { type: "LEAD" | "SUPPORT" | "ALIGN" }>
const isVote = (s: FlatSignal): s is Vote => s.type === "LEAD" || s.type === "SUPPORT" || s.type === "ALIGN"
export const noteOf = (actorId: string, round: number, s: FlatSignal | null): Note[] =>
  !s || s.type === "PASS" || s.type === "PROPOSE" || isVote(s) ? [] :
    [{ actorId, round, kind: s.type, text: s.reason, ...(s.proposalId === undefined ? {} : { proposalId: s.proposalId }) }]

/** One live plan per member: a new PROPOSE replaces its author's previous one. */
export const livePlans = (proposals: readonly Proposal[]) =>
  proposals.filter((p, i) => !proposals.slice(i + 1).some(q => q.actorId === p.actorId))

/** One directive, at the end. A legacy target resolves only against the immutable
 * prior snapshot, never against same-round arrivals or ambiguous name fragments. */
export function readBallot(text: string, round: number, actorId: string, roster: readonly Actor[],
  visible: readonly Proposal[]): FlatSignal | null {
  const line = readDirective(text)
  if (line === null) return null
  let signal: FlatSignal | null
  if (typeof line !== "string") signal = decode(line, round)
  else {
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
  if (signal && "proposalId" in signal && signal.proposalId !== undefined) {
    const owner = visible.find(p => p.id === signal.proposalId)?.actorId
    if (!owner || (isVote(signal) && (owner === actorId) !== (signal.type === "LEAD"))) return null
  }
  return signal
}

export function resolveRound(roster: readonly Actor[], previous: readonly Proposal[], turns: readonly Turn[],
  round: number, allowConsensus: boolean) {
  const actors = [...roster].sort((a,b) => compareId(a.id,b.id))
  const electorate = actors.map(a=>a.id)
  const quorum = majority(actors.length)
  const name = (id: string) => actors.find(a=>a.id===id)?.name ?? id
  const proposals = [...previous]
  const votes: Ratification[] = []
  const notes: Note[] = []
  let answered = 0
  for (const {id} of actors) {
    const inputs = turns.filter(t=>t.actorId===id)
    if (inputs.length !== 1 || inputs[0].error !== undefined || !inputs[0].signal) continue
    const s = inputs[0].signal
    if (isVote(s)) {
      const target = previous.find(p => p.id === s.proposalId)
      if (!target || (target.actorId === id) !== (s.type === "LEAD")) continue
    }
    answered++
    notes.push(...noteOf(id, round, s))
    if (s.type === "PROPOSE") {
      const p = {id:`${id}:${round}:1`,actorId:id,text:s.text,round}
      proposals.push(p)
      votes.push({actorId:id, proposalId:p.id, kind:"own"})
    } else if (isVote(s)) {
      votes.push({actorId:id, proposalId:s.proposalId, kind:s.type==="LEAD"?"own":"external", reason:s.reason})
    }
  }
  const challenges = notes.filter(n=>n.kind==="CHALLENGE")
  // Consensus needs the author's own confirmation: nobody else knows whether a plan its
  // author stopped defending still stands. A plan does not lose its votes because the
  // author's provider failed, but then it stays provisional.
  const ranking = proposals.map(p=>{
    const supporters = votes.filter(v=>v.proposalId===p.id)
    const external = supporters.filter(v=>v.kind==="external").length
    const consensus = allowConsensus && external>0 && external<supporters.length && supporters.length>=quorum
    const withdrawn = challenges.some(n=>n.actorId===p.actorId && n.proposalId===p.id)
    return {p, supporters, external, consensus, withdrawn, score:external+supporters.length}
  }).sort((a,b)=>Number(b.consensus)-Number(a.consensus) || Number(a.withdrawn)-Number(b.withdrawn) || b.score-a.score || compareId(a.p.id,b.p.id))
  const first = ranking[0]
  const decision: Decision = !first ? "none" : first.consensus ? "consensus" : "best_effort"
  const tied = !!first && !first.consensus && ranking.some((v,i)=>i>0 && v.withdrawn===first.withdrawn && v.score===first.score)
  const said = (label: string, lines: string[]) => lines.length ? `\n${label}: ${lines.join(" | ")}` : ""
  const recommendation: Candidate | null = first ? {
    participantId:first.p.actorId, displayName:name(first.p.actorId),
    proposalId:first.p.id, proposal:first.p.text, confidence:first.consensus?"quorum":"provisional",
    rationale:`${first.supporters.length}/${actors.length} distinct ratifications in round ${round}; quorum ${quorum}.${tied?" Tied; stable proposal ID tie-break.":""}${first.withdrawn?" Its own author objects to it.":""}` +
      said("In favour", first.supporters.flatMap(v=>v.reason ? [`${name(v.actorId)}: ${clip(v.reason,300)}`] : [])) +
      said("Open objections", challenges.filter(n=>n.proposalId===undefined || n.proposalId===first.p.id).map(n=>`${name(n.actorId)}: ${clip(n.text,300)}`)),
  } : null
  return {proposals, notes, decision, recommendation, tied, answered,
    withdrawn:ranking.filter(r=>r.withdrawn).map(r=>r.p.id), external:first?.external ?? 0, support:first?.supporters.length ?? 0, orderedIds:[...new Set(ranking.map(r=>r.p.actorId))],
    ballots:{round, quorum, electorate, votes} satisfies BallotRound}
}

type Resolution = ReturnType<typeof resolveRound>
/** Votes never add up across rounds, but a failed or empty later round must not erase
 * a better supported recommendation. It is displaced by a consensus, or by a round that
 * a quorum answered and whose leading plan does not lose its only outside support, or
 * when its own author withdraws it. */
export function strongest(standing: Resolution, next: Resolution): Resolution {
  if (!standing.recommendation || next.decision === "consensus") return next
  if (!next.recommendation) return standing
  // An author needs nobody's agreement to withdraw a plan.
  if (next.withdrawn.includes(standing.recommendation.proposalId)) return next
  if (next.answered < next.ballots.quorum) return standing
  return next.external > 0 || (standing.external === 0 && next.support > 0) ? next : standing
}
