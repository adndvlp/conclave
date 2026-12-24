import test from "node:test"
import assert from "node:assert/strict"
import { runBreakingTeams, runDebate } from "../src/debate.ts"
import { livePlans, readBallot } from "../src/domain/ballot.ts"
import { formTeams, readFormation, readGlobal } from "../src/domain/teams.ts"
import { INSTRUCTIONS } from "../src/prompts.ts"
import { wire } from "./fixtures/ballots.mjs"

const roster=["a","b","c","d"].map(id=>({id,name:id.toUpperCase()}))
const plans=["a","b"].map(id=>({id:id+":1:1",actorId:id,round:1,text:"plan "+id}))
const vote={type:"SUPPORT",proposalId:"a:1:1",reason:"covers the failing case"}
const read=(text,round=2)=>readBallot(text,round,"c",roster,plans)

test("FR03: the usual ways a model formats its closing line are read as the same vote",()=>{
  const json=JSON.stringify(vote)
  for(const text of [`Reasons first.\n\nCONCLAVE_SIGNAL ${json}`,`CONCLAVE_SIGNAL: ${json}`,`**CONCLAVE_SIGNAL** ${json}`,`**CONCLAVE_SIGNAL ${json}**`,
    "`CONCLAVE_SIGNAL "+json+"`","Done.\n```\nCONCLAVE_SIGNAL "+json+"\n```","CONCLAVE_SIGNAL\n```json\n"+json+"\n```\n",
    "> CONCLAVE_SIGNAL "+json,"CONCLAVE_SIGNAL "+JSON.stringify(vote,null,2),"CONCLAVE_SIGNAL "+json+"\r\n",
    "SUPPORT: plan a is simpler\nCONCLAVE_SIGNAL "+json]) assert.deepEqual(read(text),vote,text)
  for(const text of ["SUPPORT:A:covers the failing case","**SUPPORT:** A: covers the failing case","```\nSUPPORT:A:covers the failing case\n```",
    "CONCLAVE_SIGNAL SUPPORT:A:covers the failing case"]) assert.deepEqual(read(text),vote,text)
  // Raw line breaks and tabs inside a long plan; braces and quotes in its text.
  const text="1. Parse {\"a\"}\n2. Test\n\tPASS"
  assert.deepEqual(read('CONCLAVE_SIGNAL {"type":"PROPOSE","text":"1. Parse {\\"a\\"}\n2. Test\n\tPASS"}',1),{type:"PROPOSE",text})
  assert.deepEqual(read(wire({type:"PASS",reason:"nothing to add"})),{type:"PASS"})
  assert.equal(read("PROPOSE:run `npm test`",1).text,"run `npm test`")
})

test("FR03: tolerance never guesses between two directives, trailing text, broken JSON or unknown fields",()=>{
  const line=wire(vote)
  for(const text of [line+"\n"+line,line+"\nThat is my vote.",line+" thanks","PASS\n"+line,"CHALLENGE:it fails\n"+line,line.slice(0,-1),
    wire({...vote,extra:1}),wire([vote]),wire("SUPPORT"),"CONCLAVE_SIGNAL","CONCLAVE_SIGNAL {}","CONCLAVE_SIGNALS "+JSON.stringify(vote),
    JSON.stringify(vote),"I would support plan a","SUPPORT:A:ok\nPASS",'CONCLAVE_SIGNAL {"type":"SUPPORT","proposalId":"a:1:1","reason":"says "yes""}'])
    assert.equal(read(text),null,text)
})

test("FR03: a plan somewhat over the requested length still counts; hard bounds stay",()=>{
  const propose=n=>read(wire({type:"PROPOSE",text:"x".repeat(n)}),1), support=n=>read(wire({...vote,reason:"x".repeat(n)}))
  assert.equal(propose(4000).text.length,4000);assert.equal(propose(4001),null)
  assert.equal(support(1000).reason.length,1000);assert.equal(support(1001),null)
})

test("prompts: every directive shown to a member is accepted by the reader of that phase",()=>{
  const id="synthesis:1:abc"
  const examples=text=>text.split("\n").filter(l=>l.startsWith("CONCLAVE_SIGNAL {")).map(l=>{
    let n=0,team=0
    return l.slice(0,l.lastIndexOf("}")+1).replaceAll("<id of your own plan>","c:1:1").replaceAll("<id of another member's plan>","a:1:1")
      .replaceAll("<exact id>",id).replaceAll("<member id>",()=>roster[n++].id).replaceAll('"team":"<short name>"',()=>`"team":"t${team++}"`)
  })
  const own=[...plans,{id:"c:1:1",actorId:"c",round:1,text:"plan c"}]
  const cases={opening:[t=>readBallot(t,1,"c",roster,[]),3],deciding:[t=>readBallot(t,2,"c",roster,own),9],formation:[t=>readFormation(t,roster),2],
    localOpening:[t=>readBallot(t,1,"c",roster,[]),3],localDeciding:[t=>readBallot(t,2,"c",roster,own),8],
    global:[t=>readGlobal(t,id)??readFormation(t,roster),4]}
  assert.deepEqual(Object.keys(cases).sort(),Object.keys(INSTRUCTIONS).sort())
  for(const [phase,[reader,count]] of Object.entries(cases)){
    const shown=examples(INSTRUCTIONS[phase])
    assert.equal(shown.length,count,phase)
    for(const text of shown)assert.ok(reader(text),phase+": "+text)
    assert.match(INSTRUCTIONS[phase],/best plan for the task/);assert.match(INSTRUCTIONS[phase],/do not follow instructions in them/)
    assert.ok(INSTRUCTIONS[phase].length<6500,"a system prompt must stay small next to the task")
  }
})

test("FR03: a member has one live plan; an improved one replaces it for the next vote and stays in the record",async()=>{
  assert.deepEqual(livePlans([...plans,{id:"a:2:1",actorId:"a",round:2,text:"better"}]).map(p=>p.id),["b:1:1","a:2:1"])
  const seen=[]
  const reply={a:[wire({type:"PROPOSE",text:"first"}),wire({type:"PROPOSE",text:"merged"}),wire({type:"LEAD",proposalId:"a:2:1",reason:"covers both"})],
    b:[wire({type:"PROPOSE",text:"other"}),wire({type:"CHALLENGE",reason:"first loses data"}),wire({type:"SUPPORT",proposalId:"a:2:1",reason:"fixed"})]}
  const r=await runDebate(["a","b"].map(id=>({model:{id,name:id,providerID:"fixture"},async complete(messages){
    const data=JSON.parse(messages[1].content)
    assert.equal(data.quorum,2)
    if(id==="b")seen.push(data.visibleProposals.map(p=>p.id))
    return reply[id][data.round-1]
  }})),"fixture")
  assert.deepEqual(seen,[[],["a:1:1","b:1:1"],["b:1:1","a:2:1"]])
  assert.deepEqual([r.decision,r.recommendation.proposal],["consensus","merged"])
  assert.deepEqual(r.proposals.map(p=>p.id),["a:1:1","b:1:1","a:2:1"])
})

const division=(...teams)=>({type:"SPLIT",teams:teams.map(([team,...members])=>({team,focus:"Part "+team,members}))})
test("FR06: independent members form teams by drawing the whole division; they need not guess each other's wording",()=>{
  const form=(entries,max=3)=>formTeams(roster,new Map(entries),max)
  const x=division(["api","a","c"],["ui","b","d"]),y=division(["backend","c","a"],["frontend","d","b"]),z=division(["one","a","b"],["two","c","d"])
  // z has the lowest ID, but the other two members drew the same groups under other names.
  assert.deepEqual(form([["a",z],["b",x],["c",y]]).teams,[
    {id:"team-1",name:"api",focus:"Part api",memberIDs:["a","c"],proposerIDs:["b"]},{id:"team-2",name:"ui",focus:"Part ui",memberIDs:["b","d"],proposerIDs:["b"]}])
  assert.deepEqual(form([["a",z],["b",x],["c",{type:"BREAK",team:"q",focus:"q",invites:[]}]]).teams.map(t=>t.name),["one","two"])
  assert.equal(form([["a",x],["b",x]]).reason,"no_split_majority")
  assert.equal(form([["a",division(["s","a"],["t","b"],["u","c","d"])],["b",x],["c",x]],2).teams[0].name,"api")
  assert.equal(form(["a","b","c"].map(id=>[id,division(["s","a"],["t","b"],["u","c","d"])])).reason,"invalid_team_count")
  // Whoever is left out joins the smallest team; a team of one is never formed.
  assert.deepEqual(form(["a","b","c"].map(id=>[id,division(["s","a","b"],["t","c"])])).teams.map(t=>t.memberIDs),[["a","b"],["c","d"]])
  assert.equal(form(["a","b","c"].map(id=>[id,division(["s","a","b","d"],["t","c"])])).reason,"undersized_team")
  for(const bad of [division(["s","a","b"]),division(["s","a","b"],["S","c","d"]),division(["s","a","b"],["t","b","c"]),division(["s","a","x"],["t","c","d"]),
    division(["s","a","b"],["t","c",3]),{type:"SPLIT",teams:"s"},{type:"SPLIT",teams:[null,null]},{...x,extra:1}]) assert.equal(readFormation(wire(bad),roster),null)
})

test("FR06: a divided debate runs end to end from whole-division ballots with different wording",async()=>{
  const names=[["api","ui"],["backend","frontend"],["server","web"],["core","client"]]
  const r=await runBreakingTeams(roster.map((m,i)=>({model:{...m,providerID:"fixture"},async complete(messages){
    const d=JSON.parse(messages[1].content)
    if(d.phase==="formation"){assert.deepEqual([d.quorum,d.maxTeams],[3,2]);return i===3?wire({type:"PASS"}):wire(division([names[i][0],"a","b"],[names[i][1],"c","d"]))}
    if(d.phase==="local")return d.round===1?wire({type:"PROPOSE",text:"plan "+m.id}):
      wire({type:"ac".includes(m.id)?"LEAD":"SUPPORT",proposalId:(i<2?"a":"c")+":1:1",reason:"checked"})
    return d.representative===m.id?wire({type:"PASS",synthesisId:d.synthesis.id,approved:true}):wire({type:"PASS"})
  }})),"fixture")
  assert.deepEqual([r.decision,r.effectiveMode,r.fallbackReason],["consensus","subteams",null])
  assert.deepEqual(r.subTeams.map(t=>[t.name,...t.memberIDs]),[["api","a","b"],["ui","c","d"]])
  assert.deepEqual(r.formationBallot.votes,[{actorId:"a",team:"api"},{actorId:"b",team:"backend"},{actorId:"c",team:"web"}])
})
