import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

export const ROOT = fileURLToPath(new URL("../", import.meta.url))
export async function listFiles(base, folder) {
  const out = []
  async function walk(relative) {
    const entries = await readdir(join(base, relative), { withFileTypes: true })
    for (const entry of entries) {
      const path = relative + "/" + entry.name
      if (entry.isSymbolicLink()) throw new Error("Unexpected source symlink: " + path)
      if (entry.isDirectory()) await walk(path)
      else if (entry.isFile()) out.push(path)
      else throw new Error("Unexpected source entry: " + path)
    }
  }
  await walk(folder)
  return out.sort()
}
