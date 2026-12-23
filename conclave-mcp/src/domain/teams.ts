import { createHash } from "node:crypto"
import { compareId } from "./ballot.ts"
import type { Actor } from "./ballot.ts"

export type Break = {type:"BREAK"; team:string; focus:string; invites:string[]}
type Global = {type:"PASS"; synthesisId:string; approved:boolean} | {type:"BROADCAST"; message:string}
const nonempty = (v:unknown,n:number):v is string => typeof v === "string" && v.trim().length>0 && v.length<=n
const keys = (v:Record<string,unknown>, ks:string[]) => Object.keys(v).length===ks.length && ks.every(k=>Object.hasOwn(v,k))

// Extract a single trailing directive, never a directive from earlier prose or a truncated reply.
function directive(text:string):string|Record<string,unknown>|null {
  const lines=text.trim().split(/\r?\n/).map(l=>l.trim().replace(/^\*+|\*+$|^_+|_+$/g,"").trim())
  if(lines.slice(0,-1).some(l=>/^(?:CONCLAVE_SIGNAL\b|(?:BREAK|BROADCAST|PASS|LEAD|PROPOSE|SUPPORT|ALIGN|EXTEND|QUESTION|CHALLENGE|SYNTHESIZE|BUILD)(?::|$))/.test(l))) return null
  const last=lines.at(-1)??""
  if(!last.startsWith("CONCLAVE_SIGNAL ")) return last
  try {
    const obj=JSON.parse(last.slice("CONCLAVE_SIGNAL ".length))
    return !obj||typeof obj!=="object"||Array.isArray(obj)?null:obj
  } catch {return null}
}

export function readFormation(text:string,roster:readonly Actor[]):Break|{type:"PASS"}|null {
  let x:ReturnType<typeof directive>=directive(text)
  if(typeof x==="string"){
    if(x==="PASS") return {type:"PASS"}
    const m=/^BREAK:([^:]+):([^:]+)(?::(.*))?$/.exec(x)
    if(!m) return null
    x={type:"BREAK",team:m[1],focus:m[2],invites:m[3]?m[3].split(",").map(s=>s.trim()):[]}
  }
  if(!x) return null
  if(x.type==="PASS" && keys(x,["type"])) return {type:"PASS"}
  if(x.type!=="BREAK" || !keys(x,["type","team","focus","invites"]) || !nonempty(x.team,64) || !nonempty(x.focus,400) ||
    !Array.isArray(x.invites) || x.invites.length>roster.length || new Set(x.invites).size!==x.invites.length ||
    !x.invites.every(id=>typeof id==="string" && roster.some(m=>m.id===id))) return null
  return {type:"BREAK",team:x.team.trim(),focus:x.focus.trim(),invites:x.invites}
}

export function readGlobal(text:string,visibleId:string):Global|null {
  const x=directive(text)
  if(typeof x==="string") {
    const m=/^BROADCAST:(.+)$/.exec(x)
    return m && nonempty(m[1],500)?{type:"BROADCAST",message:m[1].trim()}:null
  }
  if(!x) return null
  if(x.type==="BROADCAST" && keys(x,["type","message"]) && nonempty(x.message,500)) return {type:"BROADCAST",message:x.message.trim()}
  if(x.type==="PASS" && keys(x,["type","synthesisId","approved"]) && x.synthesisId===visibleId && typeof x.approved==="boolean")
    return {type:"PASS",synthesisId:visibleId,approved:x.approved}
  return null
}

export type TeamPlan={id:string;name:string;focus:string;memberIDs:string[];proposerIDs:string[]}
export type FormationResult={ok:true;teams:TeamPlan[]}|{ok:false;reason:"no_split_majority"|"invalid_team_count"|"conflicting_focus"|"conflicting_invites"|"undersized_team"}

// A member's own choice takes priority over invitations. Without an explicit
// choice, ambiguous invitations fail closed. Assign remaining actors by size/ID.
export function formTeams(roster:readonly Actor[],ballots:ReadonlyMap<string,Break>,maxTeams:number):FormationResult {
  const voters=[...roster].sort((a,b)=>compareId(a.id,b.id))
  if(voters.filter(m=>ballots.has(m.id)).length<Math.floor(voters.length/2)+1) return {ok:false,reason:"no_split_majority"}
  const groups=new Map<string,TeamPlan>()
  for(const {id} of voters){
    const b=ballots.get(id); if(!b) continue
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
    const invited=teams.filter(t=>t.proposerIDs.some(p=>ballots.get(p)!.invites.includes(id)))
    if(invited.length>1) return {ok:false,reason:"conflicting_invites"}
    if(invited.length===1) invited[0].memberIDs.push(id)
    else free.push(id)
  }
  for(const id of free) [...teams].sort((a,b)=>a.memberIDs.length-b.memberIDs.length || compareId(a.id,b.id))[0].memberIDs.push(id)
  if(teams.some(t=>t.memberIDs.length<2)) return {ok:false,reason:"undersized_team"}
  for(const t of teams)t.memberIDs.sort(compareId)
  return {ok:true,teams}
}

/** Content-bound, immutable identity of the exact text shown to representatives. */
export function synthesisSnapshot(round:number,text:string) {
  return {id:`synthesis:${round}:${createHash("sha256").update(text).digest("hex")}`,text}
}
