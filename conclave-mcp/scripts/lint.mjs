// Source-only architectural gate. Uses the already-pinned TypeScript parser
// (no global linter and no imports from the historical Bun monorepo).
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { posix, join } from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"
import { listFiles, ROOT } from "./files.mjs"

const core = name => /^(?:src\/(?:domain|engine|ports)\/|src\/(?:schema|debate|prompts|policy)\.ts$)/.test(name)
const runtime = new Set(["@modelcontextprotocol/sdk","zod"])
const manifestName = s => s.startsWith("@") ? s.split("/").slice(0,2).join("/") : s.split("/")[0]

export function findings(file, text, sources) {
  const ast=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS)
  const errors=ast.parseDiagnostics.map(d=>ts.flattenDiagnosticMessageText(d.messageText," "))
  function fail(n,message) { errors.push(file+":"+(ast.getLineAndCharacterOfPosition(n.getStart(ast)).line+1)+": "+message) }
  function spec(n,s){
    if(typeof s!=="string"){ fail(n,"module specifier must be a string literal"); return }
    if(s.startsWith("./")||s.startsWith("../")){
      const to=posix.normalize(posix.join(posix.dirname(file),s))
      if(!to.startsWith("src/")||!sources.has(to))fail(n,"import outside standalone source or missing: "+s)
      else if(core(file)&&!core(to))fail(n,"core cannot depend on an adapter, host, transport or config: "+s)
      else if(!file.startsWith("src/host/")&&to.startsWith("src/host/"))fail(n,"optional host must not be a runtime dependency")
      return
    }
    if(core(file)){
      // Content-addressed immutable team snapshots only. No IO, transport or SDK in core.
      if(file==="src/domain/teams.ts"&&s==="node:crypto"&&ts.isImportDeclaration(n)){
        const b=n.importClause?.namedBindings
        if(b&&ts.isNamedImports(b)&&!n.importClause.name&&b.elements.length===1&&b.elements[0].name.text==="createHash"&&!b.elements[0].propertyName)return
      }
      fail(n,"external dependency not allowed in core: "+s);return
    }
    if(!s.startsWith("node:")&&!runtime.has(manifestName(s)))fail(n,"unapproved package or host dependency: "+s)
  }
  function visit(n){
    if(ts.isImportDeclaration(n)||ts.isExportDeclaration(n)){
      if(n.moduleSpecifier)spec(n,ts.isStringLiteral(n.moduleSpecifier)?n.moduleSpecifier.text:null)
    }else if(ts.isImportTypeNode(n)){
      const l=n.argument;spec(n,ts.isLiteralTypeNode(l)&&ts.isStringLiteral(l.literal)?l.literal.text:null)
    }else if(ts.isImportEqualsDeclaration(n))fail(n,"use static ESM imports")
    else if(ts.isCallExpression(n)||ts.isNewExpression(n)){
      const e=n.expression
      if(e.kind===ts.SyntaxKind.ImportKeyword){const [s]=n.arguments??[];spec(n,s&&ts.isStringLiteral(s)?s.text:null)}
      else if(ts.isIdentifier(e)&&["eval","Function","require"].includes(e.text))fail(n,"runtime code/loader delegation not allowed: "+e.text)
    }
    if(core(file)&&ts.isIdentifier(n)&&["process","Bun","fetch","WebSocket","XMLHttpRequest","globalThis"].includes(n.text))fail(n,"ambient host/IO in core: "+n.text)
    ts.forEachChild(n,visit)
  }
  visit(ast)
  if(/^\s*\/\/\s*@ts-(?:ignore|nocheck)\b/m.test(text))errors.push(file+": suppressing type checks is not permitted")
  return errors
}
export async function main(){
  const files=(await listFiles(ROOT,"src")).filter(x=>x.endsWith(".ts")), sources=new Set(files)
  const pkg=JSON.parse(await readFile(join(ROOT,"package.json"),"utf8"))
  const lock=JSON.parse(await readFile(join(ROOT,"package-lock.json"),"utf8"))
  assert.equal(pkg.private,true,"publishing is not authorized")
  assert.deepEqual(Object.keys(pkg.dependencies).sort(),[...runtime].sort())
  assert.deepEqual(pkg.dependencies,lock.packages[""].dependencies)
  assert.deepEqual(pkg.devDependencies,lock.packages[""].devDependencies)
  for(const [path,data] of Object.entries(lock.packages)){
    if(!path)continue
    assert.ok(data.resolved?.startsWith("https://registry.npmjs.org/") && /^sha512-/.test(data.integrity),"unpinned install source: "+path)
    assert.ok(!/(?:^|\/)node_modules\/(?:@opencode-ai\/|opencode(?:-ai)?(?:\/|$))/.test(path),"host runtime leaked into lockfile")
  }
  const all=(await Promise.all(files.map(async f=>findings(f,await readFile(join(ROOT,f),"utf8"),sources)))).flat()
  if(all.length)throw Error(all.join("\n"))
  console.log("Validated "+files.length+" standalone source modules, inward core imports and the private package lock.")
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main()
