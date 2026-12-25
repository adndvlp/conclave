import assert from "node:assert/strict"
import test from "node:test"
import { execWithEof, safeFailure, conclaveConnected, hostMajor, hostProjection, verifyFixture } from "./opencode-smoke.mjs"

const id="call_exact"
const response=content=>[{role:"tool",tool_call_id:id,content}]
const legacy={
  mode:"debate",recommended:"Alpha",converged:true,rounds:2,subteams:[],
  transcript:"\n[Alpha]: PROPOSE:write the deterministic deliberate fixture\n\n[Beta]: PROPOSE:document the deliberate fixture\n\n[Alpha]: LEAD:tested\n\n[Beta]: SUPPORT:Alpha:evidence\n",
}
const v2={schemaVersion:2,requestId:"synthetic",requestedMode:"debate",effectiveMode:"debate",coverage:"complete",decision:"consensus",stopReason:"quorum",converged:true,
  recommendation:{participantId:"alpha",displayName:"Alpha",proposalId:"alpha:1:1",proposal:"write the deterministic deliberate_v2 fixture",confidence:"quorum"},
  rounds:{run:2},budget:{calls:4},error:null,failures:[],
  ballots:[{phase:"debate",round:2,eligible:["alpha","beta"],quorum:2,votes:[
    {actorId:"alpha",kind:"own",proposalId:"alpha:1:1",reason:"tested"},{actorId:"beta",kind:"external",proposalId:"alpha:1:1",reason:"evidence"}
  ]}]}
const envelope=v=>({structuredContent:v,content:[{type:"text",text:JSON.stringify(v)}]})

test("T10: exact legacy tool response only; tempting substrings, different tool IDs and fabricated endorsements fail",()=>{
  assert.equal(verifyFixture(response(JSON.stringify(legacy)),id,"deliberate"),"host JSON")
  for(const content of ['Result contains "recommended": "Alpha"',JSON.stringify({...legacy,recommended:"Beta"}),
    JSON.stringify({...legacy,converged:false}),JSON.stringify({...legacy,transcript:"[Alpha]: LEAD:tested"}),
    JSON.stringify({...legacy,extra:legacy})])assert.throws(()=>verifyFixture(response(content),id,"deliberate"))
  const ok=JSON.stringify(legacy)
  for(const unrelated of [[{role:"user",tool_call_id:id,content:ok}],[{role:"tool",tool_call_id:"past",content:ok}],
    [...response(ok),...response(ok)]])assert.throws(()=>verifyFixture(unrelated,id,"deliberate"))
})
test("T10: validate exact v2 proposal, status and call count; validate equality if host exposes both MCP views",()=>{
  assert.equal(verifyFixture(response(JSON.stringify(v2)),id,"deliberate_v2"),"host JSON")
  assert.equal(verifyFixture(response(JSON.stringify(envelope(v2))),id,"deliberate_v2"),"matching text+structured")
  const different=envelope(v2); different.content[0].text=JSON.stringify({...v2,requestId:"another-run"})
  assert.throws(()=>hostProjection(different))
  const changes=[{error:{code:"PROVIDERS_FAILED"}},{ballots:[{...v2.ballots[0],votes:[]}]},{coverage:"partial"},{decision:"best_effort"},{budget:{calls:8}},{stopReason:"round_limit"},{requestedMode:"subteams"},
    {recommendation:{...v2.recommendation,participantId:"beta"}},{recommendation:{...v2.recommendation,proposalId:"alpha:2:1"}},
    {recommendation:{...v2.recommendation,proposal:"alternate plan"}}]
  for(const change of changes)assert.throws(()=>verifyFixture(response(JSON.stringify({...v2,...change})),id,"deliberate_v2"))
})
test("T11: only known host majors may select their compatibility path",()=>{
  assert.equal(hostMajor("1.19.6"),1);assert.equal(hostMajor("opencode v2.6.7\n"),2)
  for(const value of ["v3.0.0","unknown","1.19.6\n3.0.0","not actually v2.6.7"])assert.throws(()=>hostMajor(value),/Unsupported/)
})

test("T10: v1/v2 colored MCP status must match the exact server and adjacent connected status",()=>{
  assert.ok(conclaveConnected("│  ✓ conclave \x1b[90mconnected\x1b[0m\r\n"))
  assert.ok(conclaveConnected("  \x1b[1mconclave\x1b[0m  connected"))
  for (const listing of ["conclave \x1b[90mdisconnected\x1b[0m","not-conclave connected",
    "conclave-beta connected","conclave disconnected but previously connected","conclave not connected",
    "conclave\nconnected","conclave disconnected\nelsewhere connected"])
    assert.equal(conclaveConnected(listing),false,listing)
})

test("T11: CLI subprocesses receive EOF even if the executable reads piped stdin before using argv",async()=>{
  const fixture='let n=0;process.stdin.on("data",d=>n+=d.length);process.stdin.on("end",()=>console.log(n===0?"EOF":"wrong"));'
  const r=await execWithEof(process.execPath,["-e",fixture],{timeout:5000,maxBuffer:1024})
  assert.equal(r.stdout.trim(),"EOF")
})

test("T11: failed-host diagnostics distinguish timeout without printing any host content",()=>{
  const problem={killed:true,signal:"SIGTERM",stdout:'{"type":"text","data":"PRIVATE"}\n{"type":"PRIVATE"}\nPRIVATE',stderr:"PRIVATE"}
  const out=safeFailure(problem)
  assert.deepEqual(out,{cause:"timeout",signal:"SIGTERM",stdoutEvents:["text","other","non-json"],stderrBytes:7})
  assert.equal(JSON.stringify(out).includes("PRIVATE"),false)
  assert.equal(safeFailure({code:2}).cause,"exit_2")
})
