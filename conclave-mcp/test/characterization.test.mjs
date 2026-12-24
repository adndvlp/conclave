import test from "node:test"
import assert from "node:assert/strict"
import { runBreakingTeams, runDebate } from "../src/debate.ts"
import { readBallot } from "../src/domain/ballot.ts"
import { readFormation, readGlobal } from "../src/domain/teams.ts"
import { truncateUtf8 } from "../src/policy.ts"
import { confirm, coordinated, electionCases, members } from "./fixtures/ballots.mjs"

// A BASELINE BUG assertion is supposed to break when its owner fixes the bug.
// Change it to a positive requirement in that same milestone; never just delete it.
for (const { label, rows } of electionCases) {
  test(`FIXED [M2] no eligible proposal: ${label}`, async () => {
    const r = await runDebate(members(rows), "synthetic task")
    assert.equal(r.recommendation, null)
    assert.equal(r.implementer, null)
    assert.equal(r.decision, "none")
    assert.equal(r.stopReason, "no_eligible")
    assert.equal(r.converged, false)
  })
}

test("FIXED T03: reversing a tied roster preserves stable provisional recommendation", async () => {
  const rows = [["Alpha", "PROPOSE:first", "LEAD:ready"], ["Beta", "PROPOSE:second", "LEAD:ready"]]
  const roster = members(rows)
  const a = await runDebate(roster, "synthetic task")
  const b = await runDebate(members(rows).reverse(), "synthetic task")
  assert.deepEqual([a.implementer.model.id, b.implementer.model.id], ["p0", "p0"])
  assert.equal(a.tied && b.tied, true)
  assert.equal(a.converged || b.converged, false)
})

test("KEEP T03: duplicate IDs and case-folded names are rejected", async () => {
  const roster = members([["Alpha", "PASS"], ["ALPHA", "PASS"]])
  await assert.rejects(runDebate(roster, "fixture"), /Duplicate participant name/)
  roster[1].model.id = roster[0].model.id
  await assert.rejects(runDebate(roster, "fixture"), /Duplicate participant id/)
})

test("KEEP T03: reversed completion order preserves a valid two-member decision", async () => {
  async function decide(order) {
    const pending = []
    const roster = members([["Alpha", "PROPOSE:a", "LEAD:tested"], ["Beta", "PROPOSE:b", "SUPPORT:Alpha:yes"]])
    for (const [index, p] of roster.entries()) {
      const complete = p.complete
      p.complete = async () => {
        await new Promise(resolve => {
          pending[index] = resolve
          if (pending[0] && pending[1]) {
            for (const i of order) pending[i]()
            pending.length = 0
          }
        })
        return complete()
      }
    }
    const r = await runDebate(roster, "fixture")
    return [r.implementer.model.id, r.converged, r.rounds]
  }
  assert.deepEqual(await decide([0, 1]), ["p0", true, 2])
  assert.deepEqual(await decide([1, 0]), ["p0", true, 2])
})

test("FIXED T01: empty flat endorsement has no valid ballot", () => {
  assert.equal(readBallot("SUPPORT:", 2, "p1", [], []), null)
})

for (const [label, globalReply] of [["all failed", null], ["all unparseable", "not a signal"], ["generic PASS","PASS"]]) {
  test(`FIXED [M3] T04/F02: local approval plus global ${label} never certifies a synthesis`, async () => {
    const r = await runBreakingTeams(members(coordinated(globalReply)), "synthetic task")
    assert.equal(r.localBallots.filter(b=>b.round===2 && b.votes.length===2).length,2)
    assert.equal(r.globalBallots.at(-1).votes.length,0)
    assert.deepEqual(r.uncoveredTeams,r.subTeams.map(t=>t.id))
    assert.equal(r.converged,false)
    // The locally approved plans are not discarded either: they come back together, as provisional.
    assert.deepEqual([r.decision,r.recommendation.confidence,r.implementer.model.id],["best_effort","provisional","p0"])
    for(const text of ["## team-1: x","logic plan","## team-2: y","docs plan"])assert.ok(r.recommendation.proposal.includes(text),text)
  })
}

test("KEEP T04: two invited teams approve internally and explicitly ratify the published global synthesis", async () => {
  const r = await runBreakingTeams(members(coordinated(confirm)), "fixture")
  assert.deepEqual(r.subTeams.map(t => t.memberIDs),[["p0","p1"],["p2","p3"]])
  assert.equal(r.converged,true)
  const ballot=r.globalBallots.at(-1)
  assert.deepEqual(ballot.votes.map(v=>[v.teamId,v.actorId,v.synthesisId]),[["team-1","p0",ballot.snapshot.id],["team-2","p2",ballot.snapshot.id]])
  assert.deepEqual(r.recommendation.proposal,ballot.snapshot.text)
  assert.deepEqual(r.subTeamImplementers.map(t=>t.implementer.model.id),["p0","p2"])
})

test("FIXED [M3] T04: explicit fallback preserves the formation transcript", async () => {
  const r = await runBreakingTeams(members([["Alpha", "BREAK:x:formation-marker:p1", "PROPOSE:a", "LEAD:tested"],
    ["Beta", "PASS", "PROPOSE:b", "SUPPORT:Alpha:yes"], ["Gamma", "PASS", "PASS", "SUPPORT:Alpha:yes"], ["Delta", "PASS"]]), "fixture")
  assert.deepEqual([r.requestedMode,r.effectiveMode,r.fallbackReason,r.globalRounds],["subteams","debate","no_split_majority",0])
  assert.equal(r.subTeams.length,0)
  assert.equal(r.converged,true)
  assert.match(r.thread,/formation-marker/)
})

test("FIXED [M3] T04/F02: no local leader or available representative => null, not offline first member", async () => {
  const r = await runBreakingTeams(members([["Offline", null], ["A", "BREAK:x:logic", null],
    ["B", "BREAK:x:logic", null], ["C", "BREAK:y:docs", null], ["D", "BREAK:y:docs", null]]), "fixture")
  assert.equal(r.subTeams.length,2)
  assert.equal(new Set(r.subTeams.flatMap(t=>t.memberIDs)).size,5)
  assert.equal(r.subTeamImplementers.length,0)
  assert.equal(r.converged,false)
  assert.equal(r.implementer,null)
  assert.equal(r.coverage,"partial")
  assert.equal(r.decision,"none")
})

test("FIXED [M4] T05/F04: even one 117-character signal stays inside a 24-byte cap", () => {
  const thread = "[Alpha]: PROPOSE:" + "x".repeat(100)
  assert.equal(thread.length, 117)
  assert.ok(Buffer.byteLength(truncateUtf8(thread,24))<=24)
  assert.notEqual(truncateUtf8(thread,24),thread)
})

test("KEEP T01/T09: historical KIND:text directives still work in every phase that uses them", () => {
  const roster=[{id:"p0",name:"Alpha"},{id:"p1",name:"Beta"},{id:"p2",name:"Gamma"}]
  const visible=roster.slice(0,2).map(({id})=>({id:id+":1:1",actorId:id,round:1,text:"plan"}))
  const flat=(text,round)=>readBallot(text,round,"p0",roster,visible)
  assert.deepEqual(flat("note\n**PROPOSE:plan**",1),{type:"PROPOSE",text:"plan"})
  assert.deepEqual(flat("QUESTION:scope",1),{type:"QUESTION",reason:"scope"})
  assert.deepEqual(flat("LEAD:tested",2),{type:"LEAD",proposalId:"p0:1:1",reason:"tested"})
  for(const type of ["SUPPORT","ALIGN"])assert.deepEqual(flat(type+":Beta:fit",2),{type,proposalId:"p1:1:1",reason:"fit"})
  for(const type of ["BUILD","CHALLENGE","SYNTHESIZE","EXTEND"])assert.deepEqual(flat(type+":idea",2),{type,reason:"idea"})
  assert.deepEqual(readFormation("BREAK:logic:tests:p1,p2",roster),{type:"BREAK",team:"logic",focus:"tests",invites:["p1","p2"]})
  assert.deepEqual(readGlobal("BROADCAST:dependency","x"),{type:"BROADCAST",message:"dependency"})
  assert.deepEqual(readFormation("PASS",roster),{type:"PASS"})
  for(const [text,round] of [["LEAD:test",1],["SUPPORT:Beta",2],["QUESTION:late",2],["no signal",2]])assert.equal(flat(text,round),null,text)
  assert.equal(readGlobal("QUESTION:test","x"),null)
})
