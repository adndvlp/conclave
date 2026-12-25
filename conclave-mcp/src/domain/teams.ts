import { createHash } from "node:crypto"
import { clip, compareId } from "./ballot.ts"
import type { Actor } from "./ballot.ts"
import { bounded as nonempty, exactKeys as keys, readDirective as directive } from "./signal.ts"

export type Break = {type:"BREAK"; team:string; focus:string; invites:string[]}
/** A whole division of the roster. Members answer without seeing each other, so asking
 * them for matching fragments would almost never produce compatible teams. */
export type Split = {type:"SPLIT"; teams:{team:string; focus:string; members:string[]}[]}
type Global = {type:"PASS"; synthesisId?:string; approved?:boolean; reason?:string} | {type:"BROADCAST"; message:string}
export function readFormation(text:string,roster:readonly Actor[]):Break|Split|{type:"PASS"}|null {
  const known=(ids:unknown):ids is string[]=>Array.isArray(ids) && new Set(ids).size===ids.length && ids.every(id=>roster.some(m=>m.id===id))
  let x:ReturnType<typeof directive>=directive(text)
  if(typeof x==="string"){
    if(x==="PASS") return {type:"PASS"}
    const m=/^BREAK:([^:]+):([^:]+)(?::(.*))?$/.exec(x)
    if(!m) return null
    x={type:"BREAK",team:m[1],focus:m[2],invites:m[3]?m[3].split(",").map(s=>s.trim()):[]}
  }
  if(!x) return null
  if(x.type==="PASS" && keys(x,["type"],["reason"])) return {type:"PASS"}
  if(x.type==="SPLIT") {
    const teams:unknown=x.teams
    if(!keys(x,["type","teams"]) || !Array.isArray(teams) || teams.length<2 || teams.length>roster.length) return null
    const parsed=teams.flatMap(t=>t && typeof t==="object" && keys(t,["team","focus","members"]) && nonempty(t.team,64) && nonempty(t.focus,400) &&
      known(t.members) ? [{team:t.team.trim(),focus:t.focus.trim(),members:t.members}] : [])
    if(parsed.length!==teams.length || new Set(parsed.map(t=>t.team.toLowerCase())).size!==teams.length || !known(parsed.flatMap(t=>t.members))) return null
    return {type:"SPLIT",teams:parsed}
  }
  if(x.type!=="BREAK" || !keys(x,["type","team","focus","invites"]) || !nonempty(x.team,64) || !nonempty(x.focus,400) ||
    !known(x.invites)) return null
  return {type:"BREAK",team:x.team.trim(),focus:x.focus.trim(),invites:x.invites}
}

export function readGlobal(text:string,visibleId:string):Global|null {
  const x=directive(text)
  if(typeof x==="string") {
    if(x==="PASS") return {type:"PASS"}
    const m=/^BROADCAST:(.+)$/.exec(x)
    return m && nonempty(m[1],1000)?{type:"BROADCAST",message:m[1].trim()}:null
  }
  if(!x) return null
  if(x.type==="BROADCAST" && keys(x,["type","message"]) && nonempty(x.message,1000)) return {type:"BROADCAST",message:x.message.trim()}
  // A PASS that names no synthesis is a valid abstention: it never ratifies.
  if(x.type==="PASS" && keys(x,["type"],["reason"])) return {type:"PASS"}
  if(x.type==="PASS" && keys(x,["type","synthesisId","approved"],["reason"]) && x.synthesisId===visibleId && typeof x.approved==="boolean" &&
    (x.reason===undefined || nonempty(x.reason,1000)))
    return {type:"PASS",synthesisId:visibleId,approved:x.approved,...(x.reason===undefined?{}:{reason:x.reason.trim()})}
  return null
}

export type TeamPlan={id:string;name:string;focus:string;memberIDs:string[];proposerIDs:string[]}
export type FormationResult={ok:true;teams:TeamPlan[]}|{ok:false;reason:"no_split_majority"|"invalid_team_count"|"conflicting_focus"|"conflicting_invites"|"undersized_team"}

/** Complete divisions: the one most members drew alike goes first, then stable ID. */
function divisions(voters:readonly Actor[],ballots:ReadonlyMap<string,Break|Split>) {
  const plans=voters.flatMap(({id})=>{
    const b=ballots.get(id)
    return b?.type==="SPLIT" ? [{id,teams:b.teams,shape:b.teams.map(t=>t.members.toSorted(compareId).join()).sort().join("|")}] : []
  })
  const alike=(shape:string)=>plans.filter(p=>p.shape===shape).length
  return plans.sort((a,b)=>alike(b.shape)-alike(a.shape) || compareId(a.id,b.id))
}

// A member's own choice takes priority over invitations. Without an explicit
// choice, ambiguous invitations fail closed. Assign remaining actors by size/ID.
export function formTeams(roster:readonly Actor[],ballots:ReadonlyMap<string,Break|Split>,maxTeams:number):FormationResult {
  const voters=[...roster].sort((a,b)=>compareId(a.id,b.id))
  if(voters.filter(m=>ballots.has(m.id)).length<Math.floor(voters.length/2)+1) return {ok:false,reason:"no_split_majority"}
  const drawn=divisions(voters,ballots).map(({id:author,teams}):FormationResult=>teams.length>Math.min(maxTeams,Math.floor(voters.length/2)) ?
    {ok:false,reason:"invalid_team_count"} :
    complete(teams.map((t,i)=>({id:`team-${i+1}`,name:t.team,focus:t.focus,memberIDs:[...t.members],proposerIDs:[author]})),
      voters.map(v=>v.id).filter(id=>!teams.some(t=>t.members.includes(id)))))
  if(drawn.length) return drawn.find(r=>r.ok)??drawn[0]
  const groups=new Map<string,TeamPlan>()
  for(const {id} of voters){
    const b=ballots.get(id); if(b?.type!=="BREAK") continue
    const key=b.team
    const t=groups.get(key)??{id:"",name:key,focus:b.focus,memberIDs:[],proposerIDs:[]}
    if(t.focus!==b.focus) return {ok:false,reason:"conflicting_focus"}
    t.memberIDs.push(id); t.proposerIDs.push(id); groups.set(key,t)
  }
  const teams=[...groups.values()].sort((a,b)=>compareId(a.name,b.name))
  if(teams.length<2 || teams.length>Math.min(maxTeams,Math.floor(voters.length/2))) return {ok:false,reason:"invalid_team_count"}
  teams.forEach((t,i)=>{t.id=`team-${i+1}`})
  const free:string[]=[]
  for(const {id} of voters.filter(m=>!ballots.has(m.id))){
    const invited=teams.filter(t=>t.proposerIDs.some(p=>{const b=ballots.get(p);return b?.type==="BREAK"&&b.invites.includes(id)}))
    if(invited.length>1) return {ok:false,reason:"conflicting_invites"}
    if(invited.length===1) invited[0].memberIDs.push(id)
    else free.push(id)
  }
  return complete(teams,free)
}

/** Place members nobody assigned in the smallest team, then enforce the minimum size. */
function complete(teams:TeamPlan[],free:string[]):FormationResult {
  for(const id of free) [...teams].sort((a,b)=>a.memberIDs.length-b.memberIDs.length || compareId(a.id,b.id))[0].memberIDs.push(id)
  if(teams.some(t=>t.memberIDs.length<2)) return {ok:false,reason:"undersized_team"}
  for(const t of teams)t.memberIDs.sort(compareId)
  return {ok:true,teams}
}

export type TeamReport={id:string;name:string;focus:string;members:string[];approved:boolean
  plan:{author:string;proposalId:string;text:string}|null;issues:{author:string;kind:string;text:string}[];notes:{author:string;text:string}[]}
/** The document every member votes on and the caller receives: plain Markdown, built only
 * from the teams' own words, in a fixed order. */
export function synthesisText(teams:readonly TeamReport[]):string {
  const list=(title:string,rows:string[])=>rows.length ? `\n\n${title}:\n${rows.map(r=>"- "+r).join("\n")}` : ""
  return teams.map(t=>`## ${t.id}: ${t.name}\n\nFocus: ${t.focus}\nMembers: ${t.members.join(", ")}\n`+
    (t.plan ? `Plan ${t.plan.proposalId} by ${t.plan.author}, ${t.approved?"approved by the team":"not approved by the team yet"}\n\n${t.plan.text}` : "This team has no plan.")+
    list("Open issues",t.issues.map(i=>`${i.author} (${i.kind}): ${clip(i.text,400).replace(/\s+/g," ")}`))+
    list("Notes for the other teams",t.notes.map(n=>`${n.author}: ${clip(n.text,400).replace(/\s+/g," ")}`))).join("\n\n")
}

/** Content-bound, immutable identity of the exact text shown to representatives. */
export function synthesisSnapshot(round:number,text:string) {
  return {id:`synthesis:${round}:${createHash("sha256").update(text).digest("hex")}`,text}
}
