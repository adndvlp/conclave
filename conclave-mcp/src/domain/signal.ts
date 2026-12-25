/** The one reader of closing directives, shared by every phase. It accepts how models
 * actually write (code fences, bold, a colon, JSON over several lines) but never guesses:
 * two directives, text after the directive or broken JSON are not a vote. */
const legacy = /^(PROPOSE|QUESTION|BUILD|CHALLENGE|SYNTHESIZE|EXTEND|PASS|SUPPORT|ALIGN|LEAD|BROADCAST|BREAK)(?::|$)/
const marker = /^[ \t>]*[*_`]*CONCLAVE_SIGNAL(?![A-Za-z0-9])[*_`]*[ \t]*:?[ \t]*[*_`]*/gm

/** Undo Markdown emphasis around a whole line, or around its first word. */
function plain(line: string): string {
  const [, mark, rest] = /^[\s>]*([*_`]*)(.*?)\s*$/.exec(line) ?? ["", "", ""]
  const close = [...mark].reverse().join("")
  return (mark && rest.endsWith(close) ? rest.slice(0, -close.length) : rest.replace(close, "")).trim()
}

/** The leading JSON object and what follows it. Raw line breaks inside its strings,
 * which strict JSON forbids and models often write in long plans, are escaped. */
function leadingObject(text: string): [string, string] | null {
  let out = "", depth = 0, quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted && c === "\\") { out += c + (text[++i] ?? ""); continue }
    if (c === '"') quoted = !quoted
    out += quoted && c < " " ? JSON.stringify(c).slice(1, -1) : c
    if (quoted) continue
    if (c === "{") depth++
    if (c === "}" && --depth === 0) return [out, text.slice(i + 1)]
  }
  return null
}

/** A JSON object for the canonical form, one line for the historical `KIND:text` form. */
export function readDirective(text: string): string | Record<string, unknown> | null {
  const marks = [...text.matchAll(marker)]
  if (marks.length > 1) return null
  const mark = marks.at(0)
  const lines = text.slice(0, mark?.index).split(/\r?\n/).map(plain)
  while (lines.at(-1) === "") lines.pop()
  if (!mark) {
    const last = lines.pop() ?? ""
    return legacy.test(last) && !lines.some(l => legacy.test(l)) ? last : null
  }
  const body = text.slice(mark.index + mark[0].length).replace(/^\s*(?:```\w*\s*)?/, "")
  if (!body.startsWith("{")) {
    const only = body.trim().split(/\r?\n/).map(plain).filter(Boolean)
    return only.length === 1 && legacy.test(only[0]) && !lines.some(l => legacy.test(l)) ? only[0] : null
  }
  const found = leadingObject(body)
  if (!found || !/^[\s*_`]*$/.test(found[1])) return null
  try {
    const value: unknown = JSON.parse(found[0])
    if (!value || typeof value !== "object" || Array.isArray(value)) return null
    const signal = value as Record<string, unknown>
    // Announcing the same choice in prose is not a second directive; a different one is.
    return lines.some(l => { const kind = legacy.exec(l)?.[1]; return kind !== undefined && kind !== signal.type }) ? null : signal
  } catch { return null }
}

export const bounded = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim().length > 0 && v.length <= max
export const exactKeys = (v: object, required: string[], optional: string[] = []) =>
  required.every(k => Object.hasOwn(v, k)) && Object.keys(v).every(k => required.includes(k) || optional.includes(k))
