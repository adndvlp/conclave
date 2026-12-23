import assert from "node:assert/strict"
import test from "node:test"
import { findings } from "../scripts/lint.mjs"

const src=new Set(["src/debate.ts","src/schema.ts","src/engine/subteams.ts","src/domain/teams.ts",
  "src/config.ts","src/host/opencode/handoff.ts","src/adapters/endpoint.ts","src/server.ts"])
const check=(file,source)=>findings(file,source,src)
test("T13: static module graph allows portable core imports and rejects host, transport, legacy tree and computed loaders",()=>{
  assert.deepEqual(check("src/debate.ts",'import type { Model } from "./schema.ts"'),[])
  assert.deepEqual(check("src/domain/teams.ts",'import { createHash } from "node:crypto"'),[])
  assert.deepEqual(check("src/adapters/endpoint.ts",'import { lookup } from "node:dns"'),[])
  for(const [file,source] of [
    ["src/domain/teams.ts",'import { randomBytes } from "node:crypto"'],
    ["src/engine/subteams.ts",'import { readFile } from "node:fs/promises"'],
    ["src/debate.ts",'import type { Config } from "./config.ts"'],
    ["src/debate.ts",'export * from "@opencode-ai/sdk"'],
    ["src/config.ts",'import "../../packages/opencode/src/index.ts"'],
    ["src/server.ts",'import "./host/opencode/handoff.ts"'],
    ["src/debate.ts",'const x = import("./adapters/endpoint.ts")'],
    ["src/debate.ts",'function f(name:string){ return import(name) }'],
    ["src/debate.ts",'const x = require("node:net")'],
    ["src/engine/subteams.ts",'const x = fetch("http://invalid.example")'],
    ["src/debate.ts",'type T = typeof import("@opencode-ai/sdk")'],
    ["src/config.ts",'import "https://untrusted.invalid/remote.js"'],
  ]) assert.ok(check(file,source).length>0,file+": "+source)
})
