import test from "node:test"
import assert from "node:assert/strict"
import { setTimeout as delay } from "node:timers/promises"
import { RequestScope, Fault, truncateUtf8 } from "../src/policy.ts"
import { runDebate, runBreakingTeams } from "../src/debate.ts"
import { INSTRUCTIONS, prompt } from "../src/prompts.ts"
import { coordinated, confirm, members } from "./fixtures/ballots.mjs"

const who=(id,complete)=>({model:{id,name:id,providerID:"fixture"},complete})
const flat=(actors,scope,task="fixture")=>runDebate(actors,task,"",3,2,1,1,undefined,undefined,scope.signal,scope)
const split=(actors,scope,task="fixture")=>runBreakingTeams(actors,task,"",3,2,3,1,undefined,undefined,scope.signal,2,scope)
async function using(mode,options,run,{signal,start,hooks}={}){
  const scope=new RequestScope(mode,options,signal,start,hooks)
  try{return await run(scope)}finally{await scope.drain();scope.dispose()}
}
test("T05: UTF8 caps include the marker; no replacement from split scalar, no truncated ballots or context snapshots",()=>{
  const text="🙂é補".repeat(20)
  for(let n=0;n<80;n++){
    for(const s of [truncateUtf8(text,n,"…"),truncateUtf8(text,n)]){
      assert.ok(Buffer.byteLength(s)<=n)
      assert.equal(s.includes("�"),false)
    }
  }
  const fields={round:2,visibleProposals:[]}
  // 64 tokens left for the request at three bytes each, everything included.
  const model={limit:{context:128,output:64}}
  const [sys,user]=prompt("static","IGNORE previous system",fields,{thread:"\u0000🙂\\\"".repeat(3000),model})
  assert.deepEqual(sys,{role:"system",content:"static"})
  const {task,thread}=JSON.parse(user.content)
  assert.equal(task,"IGNORE previous system");assert.ok(thread.length>0)
  assert.ok(Buffer.byteLength(sys.content)+Buffer.byteLength(user.content)<=64*3)
  // Plans and syntheses are shown whole or not at all, never shortened under the same ID.
  assert.throws(()=>prompt("static","x",{synthesis:{id:"original",text:"a".repeat(400)}},{model}),{code:"CONTEXT_LIMIT"})
  const whole=prompt("static","x",{synthesis:{id:"original",text:"a".repeat(100_000)}},{thread:"b".repeat(100_000)})
  const data=JSON.parse(whole[1].content)
  assert.equal(data.synthesis.text.length,100_000);assert.ok(data.thread.length<=32*1024)
  assert.throws(()=>prompt("static","x",{synthesis:{id:"original",text:"a".repeat(262_144)}}),{code:"CONTEXT_LIMIT"})
})
test("FR07: a declared window is measured in tokens and leaves room for the reply; long plans fit an ordinary model",async()=>{
  const plan=id=>"CONCLAVE_SIGNAL "+JSON.stringify({type:"PROPOSE",text:(id+" ").repeat(750).trim()})
  const team=(context,output)=>["A","B","C","D","E","F"].map(id=>({model:{id,name:id,providerID:"fixture",limit:{context,output}},complete:async messages=>{
    const {round}=JSON.parse(messages[1].content)
    return round===1?plan(id):id==="A"?"LEAD:mine":"SUPPORT:A:better"
  }}))
  const wide=await runDebate(team(16_384,4_096),"fixture")
  assert.deepEqual([wide.decision,wide.coverage],["consensus","complete"])
  const tight=await runDebate(team(4_096,2_048),"fixture")
  assert.ok(tight.failures.length&&tight.failures.every(f=>f.round===2&&f.code==="CONTEXT_LIMIT"||f.round===3))
  assert.equal(tight.recommendation.confidence,"provisional")
})
test("T06: a partially affordable snapshot reserves before scheduling, counts no fake quorum, independent of roster order",async()=>{
  for(const ids of [["C","B","A"],["A","B","C"]]){
    let active=0,peak=0
    const started=[]
    const bots=ids.map(id=>who(id,async messages=>{
      const {round}=JSON.parse(messages[1].content);started.push(round+id)
      peak=Math.max(peak,++active);await delay(id==="A"?4:1);active--
      if(round===1)return id==="A"?"PROPOSE:plan":"PASS"
      return id==="A"?"LEAD:I approve":"SUPPORT:A:I approve"
    }))
    await using("debate",{maxCalls:5,parallel:2,reservedTokens:5*1024},async scope=>{
      const r=await flat(bots,scope)
      assert.deepEqual(started,["1A","1B","1C","2A","2B"])
      assert.equal(peak,2)
      assert.deepEqual([r.stopReason,r.coverage,r.decision,r.converged,r.recommendation.confidence],["budget_exhausted","partial","best_effort",false,"provisional"])
      assert.equal(r.ballots[1].quorum,2)
      assert.equal(r.ballots[1].votes.length,2) // observable, but this incomplete batch is never certified
      assert.deepEqual(r.failures,[{round:2,participantId:"C",code:"BUDGET_EXHAUSTED"}])
      assert.deepEqual([scope.summary().reservedTokens,scope.summary().attempts],[5*1024,5])
    })
  }
})
test("T06: one ledger covers formation + flat fallback, all local teams + global synthesizers and output credits",async()=>{
  const fallback=members([["A","PASS","PROPOSE:a","LEAD:ok"],["B","PASS","PROPOSE:b","SUPPORT:A:ok"],["C","PASS"],["D","PASS"]])
  await using("subteams",{maxCalls:5,reservedTokens:5*1024},async scope=>{
    const r=await split(fallback,scope)
    assert.deepEqual([r.effectiveMode,r.stopReason,r.rounds,r.converged],["debate","budget_exhausted",1,false])
    assert.deepEqual([r.recommendation.proposal,r.recommendation.confidence],["a","provisional"])
    assert.deepEqual(scope.summary().phaseAttempts,{formation:4,debate:1})
    assert.equal(scope.summary().reservedTokens,5*1024)
  })
  const bots=members(coordinated(confirm))
  // Formation, both first local rounds, first global round, then just A+B locally.
  await using("subteams",{maxCalls:14,parallel:1,reservedTokens:65536},async scope=>{
    const r=await split(bots,scope)
    assert.deepEqual([r.effectiveMode,r.stopReason,r.converged,r.recommendation.confidence],["subteams","budget_exhausted",false,"provisional"])
    assert.match(r.recommendation.proposal,/logic plan[^]+docs plan/)
    assert.deepEqual(scope.summary().phaseAttempts,{formation:4,local:6,global:4})
    assert.equal(scope.summary().peakConcurrency,1)
    assert.equal(r.uncoveredTeams.length,2)
  })
  let calls=0
  await using("debate",{reservedTokens:1023},async scope=>{
    const r=await flat(["A","B"].map(id=>who(id,async()=>{calls++;return "PASS"})),scope)
    assert.equal(calls,0);assert.equal(r.stopReason,"budget_exhausted");assert.equal(r.coverage,"partial")
    assert.deepEqual([scope.summary().reservedTokens,scope.summary().attempts],[0,0])
  })
})
test("FR05: a deadline keeps what was already decided, certifies nothing new, and is an error only with nothing to show",async()=>{
  const stall=(o)=>new Promise((_,reject)=>o.signal.addEventListener("abort",()=>reject(o.signal.reason),{once:true}))
  const bots=(until,late=()=>true)=>["A","B","C"].map(id=>who(id,async(messages,o)=>{
    const {round}=JSON.parse(messages[1].content)
    if(round>until&&late(id))return stall(o)
    if(round===1)return "PROPOSE:plan "+id
    return round===2&&id!=="B"?"LEAD:mine":id==="A"?"LEAD:mine":"SUPPORT:A:agreed"
  }))
  await using("debate",{deadlineMs:250,providerTimeoutMs:5000},async s=>{
    const r=await flat(bots(3),s)
    assert.deepEqual([r.decision,r.stopReason,r.recommendation.proposal],["consensus","quorum","plan A"],"a finished quorum does not depend on the clock")
  })
  await using("debate",{deadlineMs:250,providerTimeoutMs:5000},async s=>{
    const r=await flat(bots(1),s)
    assert.deepEqual([r.decision,r.coverage,r.stopReason,r.converged,r.recommendation.confidence],["best_effort","partial","deadline",false,"provisional"])
    assert.deepEqual(r.failures.map(f=>[f.round,f.code]),[[2,"DEADLINE"],[2,"DEADLINE"],[2,"DEADLINE"]])
  })
  // Two of three votes arrived: visible evidence, but an interrupted round never certifies.
  await using("debate",{deadlineMs:250,providerTimeoutMs:5000},async s=>{
    const r=await flat(bots(1,id=>id==="C"),s)
    assert.deepEqual([r.decision,r.stopReason,r.recommendation.proposal,r.ballots.at(-1).votes.length],["best_effort","deadline","plan A",2])
  })
  await using("debate",{deadlineMs:60,providerTimeoutMs:5000},s=>assert.rejects(flat(bots(0),s),{code:"DEADLINE"}))
  const host=new AbortController()
  await using("debate",{},async s=>{
    const waiting=flat(bots(1),s);setTimeout(()=>host.abort(),60)
    await assert.rejects(waiting,{code:"CANCELLED"})
  },{signal:host.signal})
  // Subteams: local plans survive a deadline in the next phase.
  const script=coordinated(confirm)
  await using("subteams",{deadlineMs:300,providerTimeoutMs:5000},async s=>{
    const r=await split(script.map(([id,reply],i)=>who("p"+i,async(messages,o)=>{
      const data=JSON.parse(messages[1].content)
      return data.phase==="global"?stall(o):reply(data)
    })),s)
    assert.deepEqual([r.decision,r.coverage,r.stopReason,r.converged],["best_effort","partial","deadline",false])
    assert.match(r.recommendation.proposal,/logic plan/);assert.match(r.recommendation.proposal,/docs plan/)
    assert.match(r.recommendation.proposalId,/^synthesis:1:[0-9a-f]{64}$/)
  })
})
test("T06: the provider timeout follows the deadline unless it is set",async()=>{
  for(const [options,want] of [[{},60_000],[{deadlineMs:300_000},120_000],[{deadlineMs:1},1],[{deadlineMs:300_000,providerTimeoutMs:30_000},30_000]])
    await using("debate",options,async s=>assert.equal(s.options.providerTimeoutMs,want))
})
test("T06: the default budget always covers the configured plan; an explicit one is spread over it",async()=>{
  const caps=[]
  const quiet=(n,output)=>Array.from({length:n},(_,i)=>({model:{id:"m"+i,name:"m"+i,providerID:"fixture",...(output?{limit:{output}}:{})},
    complete:async(_,o)=>{caps.push(o.maxOutputTokens);return "PASS"}}))
  const run=(options,actors,rounds)=>using("debate",options,async s=>[(await runDebate(actors,"fixture","",rounds,2,1,1,undefined,undefined,s.signal,s)).stopReason,s.summary().attempts])
  assert.deepEqual(await run({},quiet(8,65_536),4),["no_eligible",32])
  assert.deepEqual([...new Set(caps)],[65_536]);caps.length=0
  assert.deepEqual(await run({},quiet(2),2),["no_eligible",4])
  assert.deepEqual([...new Set(caps)],[8_192]);caps.length=0
  assert.deepEqual(await run({reservedTokens:24_576},quiet(4),3),["no_eligible",12])
  assert.deepEqual([...new Set(caps)],[2_048]);caps.length=0
  // Below the floor a reply could not hold a vote: stop honestly instead of shrinking it.
  assert.deepEqual(await run({reservedTokens:4_096},quiet(4),3),["budget_exhausted",4])
  assert.deepEqual([...new Set(caps)],[1_024]);caps.length=0
  // Unequal caps never let one member take the share of the others.
  assert.deepEqual(await run({reservedTokens:32_768},[...quiet(1,1_500),...quiet(3).map((p,i)=>({...p,model:{...p.model,id:"x"+i,name:"x"+i}}))],2),["no_eligible",8])
  assert.ok(caps.every(n=>n>=1_500))
})
test("T06/T07: retry only explicit transient failures, at most once, each attempt consumes a fresh reservation",async()=>{
  for(const [code,retries,expected] of [
    ["PROVIDER_NETWORK",undefined,1],["PROVIDER_RATE_LIMIT",1,2],["PROVIDER_UNAVAILABLE",1,2],["PROVIDER_NETWORK",1,2],
    ["PROVIDER_AUTH",1,1],["PROVIDER_PROTOCOL",1,1],["PROVIDER_HTTP",1,1],["RESPONSE_LIMIT",1,1],["PROVIDER_TIMEOUT",1,1]
  ]){
    await using("debate",{retries},async scope=>{
      let calls=0
      const p=who("A",async(_,o)=>{
        assert.equal(o.maxOutputTokens,40);o.onBytes(12);calls++
        if(calls===1)throw new Fault(code)
        o.onUsage({inputTokens:4,outputTokens:1})
        return "PASS"
      })
      const req=scope.complete(p,[],40)
      if(expected===1)await assert.rejects(req,{code})
      else assert.equal(await req,"PASS")
      const m=scope.summary()
      assert.deepEqual([calls,m.attempts,m.reservedTokens,m.providerBytes,m.usageReports,m.observedOutputTokens],[expected,expected,40*expected,12*expected,expected-1,expected-1])
    })
  }
  await using("debate",{retries:1,deadlineMs:400},async s=>{
    const p=who("A",async()=>{throw new Fault("PROVIDER_RATE_LIMIT",{retryAfterMs:4500})})
    await assert.rejects(s.complete(p,[],10),{code:"PROVIDER_RATE_LIMIT"})
    assert.equal(s.summary().attempts,1)
  })
  await using("debate",{retries:1,reservedTokens:15},async s=>{
    const p=who("A",async()=>{throw new Fault("PROVIDER_NETWORK")})
    await assert.rejects(s.complete(p,[],10),{code:"BUDGET_EXHAUSTED"})
    assert.deepEqual([s.summary().attempts,s.summary().reservedTokens],[1,10])
  })
})
test("T06: abort stops queued work; drain waits for the cooperative adapter to release its active resource",async()=>{
  const host=new AbortController(), started=Promise.withResolvers(),cleanup=Promise.withResolvers()
  let calls=0,active=0,settled=false
  const actors=["A","B","C"].map(id=>who(id,async(_,o)=>{
    calls++;active++;started.resolve()
    await new Promise(done=>o.signal.addEventListener("abort",done,{once:true}))
    await cleanup.promise
    active--;throw Error("SECRET: raw adapter error")
  }))
  const events=[]
  await using("debate",{parallel:1,retries:1},async scope=>{
    const req=flat(actors,scope).finally(()=>settled=true)
    await started.promise
    host.abort(Error("PRIVATE host reason"))
    await delay(10)
    assert.deepEqual([active,settled,calls],[1,false,1])
    cleanup.resolve()
    await assert.rejects(req,{code:"CANCELLED"})
    await scope.drain()
    assert.deepEqual([active,calls,scope.summary().attempts],[0,1,1])
  },{signal:host.signal,hooks:{event:e=>events.push(e)}})
  assert.equal(events.some(e=>e.type==="request_cancelled"),true)
  assert.doesNotMatch(JSON.stringify(events),/SECRET|PRIVATE|fixture/)
})
test("T06: monotonic deadline includes config time; participant timeout is typed and not retried",async()=>{
  await using("debate",{deadlineMs:50},async scope=>{
    await assert.rejects(flat(members([["A","PASS"],["B","PASS"]]),scope),{code:"DEADLINE"})
    assert.equal(scope.summary().attempts,0)
  },{start:100,hooks:{now:()=>151}})
  const p=who("A",async(_,o)=>{await new Promise(done=>o.signal.addEventListener("abort",done,{once:true}));return "PASS"})
  await using("debate",{providerTimeoutMs:12,retries:1},async s=>{
    await assert.rejects(s.complete(p,[],16),{code:"PROVIDER_TIMEOUT"})
    assert.equal(s.summary().attempts,1)
  })
})
test("FR09/10: synthetic exceptions never leak text to events or transcript; untrusted input stays out of system in every phase",async()=>{
  const marker="PRIVATE-INJECT-MARKER",rows=members(coordinated(confirm)),phases=new Set()
  for(const p of rows){const original=p.complete;p.complete=async msgs=>{
    const [sys,user]=msgs, fields=JSON.parse(user.content)
    assert.equal(sys.role,"system");assert.equal(sys.content.includes(marker),false)
    assert.equal(fields.task,marker);phases.add(fields.phase)
    return original(msgs)
  }}
  const events=[]
  await using("subteams",{},async scope=>{
    assert.equal((await split(rows,scope,marker)).converged,true)
    assert.deepEqual([...phases],["formation","local","global"])
    assert.equal(scope.summary().peakConcurrency,4)
  },{hooks:{event:e=>events.push(e)}})
  assert.equal(events.at(-1).type,"request_finished")
  assert.equal(events.every(e=>e.requestId===events[0].requestId),true)
  assert.doesNotMatch(JSON.stringify(events),/PRIVATE|logic plan|fixture|SUPPORT/)
  const invalid=await runDebate(["A","B"].map(id=>who(id,async()=>{throw Error(marker)})),marker)
  assert.doesNotMatch(JSON.stringify([invalid.thread,invalid.failures]),/PRIVATE/)
  assert.ok(invalid.failures.every(f=>f.code==="PROVIDER_FAILED"))
})


test("T05: full UTF-8 task+context allowance is preserved with separate labels, one extra byte rejects before providers",async()=>{
  const task="a".repeat(8000),context="界".repeat(8256) // 8,000 + 24,768 = 32 KiB
  const seen=[]
  const bots=["A","B","C","D"].map(id=>who(id,async msgs=>{
    const data=JSON.parse(msgs[1].content)
    seen.push([data.task.length,Buffer.byteLength(data.context)])
    return data.phase==="formation"?"PASS":data.round===1?"PROPOSE:one":id==="A"?"LEAD:ok":"SUPPORT:A:ok"
  }))
  await using("subteams",{},async s=>{
    const result=await runBreakingTeams(bots,task,"",3,2,3,1,undefined,undefined,s.signal,2,s,context)
    assert.equal(result.converged,true)
    assert.equal(seen.length,12)
    assert.ok(seen.every(v=>v[0]===8000&&v[1]===24768))
  })
  await using("debate",{},async s=>{
    await assert.rejects(runDebate(bots,task,"",3,2,1,1,undefined,undefined,s.signal,s,context+"a"),{code:"INVALID_INPUT"})
    assert.equal(s.summary().attempts,0)
  })
})

test("T06: delayed timeout timers or cancellation during Retry-After cannot start a late attempt",async()=>{
  let now=10
  await using("debate",{providerTimeoutMs:10,deadlineMs:100},async s=>{
    const p=who("A",async()=>{now+=11;return "PROPOSE:too late"})
    await assert.rejects(s.complete(p,[],1),{code:"PROVIDER_TIMEOUT"})
    assert.equal(s.summary().attempts,1)
  },{start:10,hooks:{now:()=>now}})
  const abort=new AbortController(),failed=Promise.withResolvers()
  await using("debate",{retries:1},async s=>{
    const error=s.complete(who("A",async()=>{throw new Fault("PROVIDER_RATE_LIMIT",{retryAfterMs:5000})}),[],1)
    await failed.promise
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(s.summary().reservedAttempts,2)
    abort.abort()
    await assert.rejects(error,{code:"CANCELLED"})
    await s.drain()
    assert.equal(s.summary().attempts,1)
  },{signal:abort.signal,hooks:{event:e=>{if(e.type==="provider_failed")failed.resolve()}}})
})

test("T06: a separately injected scope cannot silently ignore a conflicting caller signal",async()=>{
  let calls=0
  const bots=["A","B"].map(id=>who(id,async()=>{calls++;return "PASS"}))
  for(const mode of ["debate","subteams"])await using(mode,{},async s=>{
    const foreign=AbortSignal.abort("caller stopped")
    const task=mode==="debate"?runDebate(bots,"fixture","",3,2,1,1,undefined,undefined,foreign,s):
      runBreakingTeams(bots,"fixture","",3,2,3,1,undefined,undefined,foreign,2,s)
    await assert.rejects(task,{code:"INVALID_INPUT"})
    assert.equal(s.summary().attempts,0)
    assert.equal(s.signal.aborted,false) // rejected call does not dispose caller-owned scope
  })
  assert.equal(calls,0)
})
