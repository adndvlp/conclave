// Synthetic historical signal transcripts. No API tokens, network, timers or user data.
// The last reply repeats; null means a provider failure, not an abstention.
export function members(rows) {
  return rows.map(([name, ...script], index) => {
    let n = 0
    return {
      model: { id: `p${index}`, name, providerID: "fixture" },
      async complete() {
        const reply = script[Math.min(n++, script.length - 1)]
        if (reply === null) throw new Error("fixture unavailable")
        return reply
      },
    }
  })
}

export const electionCases = [
  { label: "T01/F01: self-support counts as agreement",
    rows: [["Alpha", "PASS", "SUPPORT:Alpha:yes"], ["Beta", "PASS"]],
    observed: ["Alpha", true, 2] },
  { label: "T01/F01: exact longer name resolves to earlier short name",
    rows: [["GPT", "PASS"], ["GPT Pro", "PASS"], ["Third", "PASS", "SUPPORT:GPT Pro:yes"]],
    observed: ["GPT", true, 3] },
  { label: "T02/F01: one external supporter counts twice across rounds",
    rows: [["Alpha", "PASS"], ["Beta", "PASS", "SUPPORT:Alpha:yes"], ["Gamma", "PASS"]],
    observed: ["Alpha", true, 3] },
  { label: "T02/F01: vote for unavailable Alpha certifies Beta",
    rows: [["Alpha", null], ["Beta", "PASS", "SUPPORT:Alpha:yes"], ["Gamma", "PASS"]],
    observed: ["Beta", true, 2] },
  { label: "T02/F01: all abstain, first member recommended",
    rows: [["First", "PASS"], ["Second", "PASS"]],
    observed: ["First", false, 3] },
]

// Call order (per member): formation, internal, global, internal, global.
export const coordinated = (globalReply) => [
  ["Alpha", "BREAK:x:logic:Beta", "PROPOSE:logic plan", globalReply, "LEAD:logic", globalReply],
  ["Beta", "PASS", "PROPOSE:case", globalReply, "SUPPORT:Alpha:yes", globalReply],
  ["Gamma", "BREAK:y:docs:Delta", "PROPOSE:docs plan", globalReply, "LEAD:docs", globalReply],
  ["Delta", "PASS", "PROPOSE:note", globalReply, "ALIGN:Gamma:yes", globalReply],
]
