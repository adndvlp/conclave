// Minimal style contract. LF and CRLF checkouts are equivalent. No wholesale
// reformat of the historical fork; compact fixtures may keep their layout.
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { listFiles, ROOT } from "./files.mjs"

const files = ["package.json","package-lock.json","tsconfig.json","tsconfig.build.json","README.md",
  ...(await Promise.all(["bin","src","scripts","examples","test"].map(dir=>listFiles(ROOT,dir)))).flat()]
const failures = []
for (const file of files.filter(f=>/\.(?:ts|mjs|json|md)$/.test(f))) {
  const bytes = await readFile(join(ROOT,file))
  const lines = new TextDecoder("utf-8",{fatal:true, ignoreBOM:true}).decode(bytes).replaceAll("\r\n","\n")
  if (lines.startsWith("\uFEFF") || lines.includes("\r") || /[\t ]+$/m.test(lines) || !lines.endsWith("\n") || lines.endsWith("\n\n"))
    failures.push(file + ": require UTF-8 without BOM, no dangling whitespace, one final newline")
  if (file.endsWith(".json")) {
    const json = JSON.parse(lines)
    if (["package.json","package-lock.json","tsconfig.build.json"].includes(file) &&
        JSON.stringify(json,null,2)+"\n" !== lines) failures.push(file + ": use two-space JSON")
  }
}
if (failures.length) throw Error(failures.join("\n"))
console.log("Format checks passed for standalone source, examples, tests and manifests.")
