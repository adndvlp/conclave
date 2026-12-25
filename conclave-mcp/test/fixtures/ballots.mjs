// Synthetic historical signal transcripts. No API tokens, network, timers or user data.
// The last reply repeats; null means a provider failure, not an abstention.
export function members(rows) {
  return rows.map(([name, ...script], index) => {
    let n = 0
    return {
      model: { id: `p${index}`, name, providerID: "fixture" },
      async complete(messages) {
        const reply = script[Math.min(n++, script.length - 1)]
        if (reply === null) throw new Error("fixture unavailable")
        return typeof reply === "function" ? reply(JSON.parse(messages[1].content)) : reply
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

// Preserve the original two-team debate, now with three explicit split votes
// from four actors and exact member IDs. Different phases use independent ballots.
export const wire = signal => "CONCLAVE_SIGNAL " + JSON.stringify(signal)
export const confirm = ({synthesis}) => wire({type:"PASS",synthesisId:synthesis.id,approved:true})
export const coordinated = (globalReply, firstBroadcast = false) => ["Alpha","Beta","Gamma","Delta"].map((name,i)=>[name, data=>{
  if(data.phase==="formation")return [
    "BREAK:x:logic:p1","BREAK:x:logic","BREAK:y:docs:p3","PASS"][i]
  if(data.phase==="local"){
    if(data.round===1)return "PROPOSE:" + ["logic plan","case","docs plan","note"][i]
    return ["LEAD:logic","SUPPORT:Alpha:yes","LEAD:docs","ALIGN:Gamma:yes"][i]
  }
  if(data.phase==="global" && data.globalRound===1) return firstBroadcast && i===0 ? "BROADCAST:complete" : "PASS"
  if(globalReply===null)throw Error("global fixture offline")
  return typeof globalReply==="function"?globalReply(data):globalReply
}])
