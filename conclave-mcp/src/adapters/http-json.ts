import { request as http, type ClientRequest, type IncomingMessage } from "node:http"
import { request as https } from "node:https"
import { Fault } from "../policy.ts"
import { guardedLookup, type Destination } from "./endpoint.ts"

export const RESPONSE_BYTES = 256 * 1024
function aborted(signal: AbortSignal): Fault {
  const reason: unknown = signal.reason
  return reason instanceof Fault && ["DEADLINE","PROVIDER_TIMEOUT","CANCELLED"].includes(reason.code)
    ? reason : new Fault("CANCELLED")
}
const active = (signal: AbortSignal) => { if (signal.aborted) throw aborted(signal) }
const temporary = new Set(["ECONNRESET", "ECONNREFUSED", "ECONNABORTED", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH"])
function networkFault(e: unknown, signal: AbortSignal): Fault {
  if (signal.aborted) return aborted(signal)
  if (e instanceof Fault) return e
  const code = e && typeof e === "object" && "code" in e ? e.code : undefined
  return new Fault(typeof code === "string" && temporary.has(code) ? "PROVIDER_NETWORK" : "PROVIDER_PROTOCOL")
}
function retryAfter(value: string | undefined): number | undefined {
  if (!value) return
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1000, Number.MAX_SAFE_INTEGER)
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined
}
function checkStatus(res: IncomingMessage) {
  const status = res.statusCode
  if (status === 200) return
  if (status === 401 || status === 403) throw new Fault("PROVIDER_AUTH", { status })
  if (status === 429 || status === 503) throw new Fault(status === 429 ? "PROVIDER_RATE_LIMIT" : "PROVIDER_UNAVAILABLE",
    { status, retryAfterMs: retryAfter(res.headers["retry-after"]) })
  if (status !== undefined && status >= 300 && status < 400) throw new Fault("PROVIDER_PROTOCOL", { status })
  throw new Fault("PROVIDER_HTTP", { status })
}

/** One POST. No redirects, proxy selection, automatic retries or live connections
 * retained between calls. A capped HTTP/1.1 stream prevents pre-parse buffering
 * and avoids compressed-size/decompressed-size ambiguity by requesting identity. */
export async function postJson(dest: Destination, body: object, headers: Readonly<Record<string,string>>, signal: AbortSignal,
  onBytes?: (n:number)=>void): Promise<unknown> {
  active(signal)
  let req: ClientRequest | undefined, res: IncomingMessage | undefined, closed: Promise<void> | undefined
  try {
    const serialized = JSON.stringify(body)
    if (Buffer.byteLength(serialized,"utf8") > 512 * 1024) throw new Fault("CONTEXT_LIMIT")
    res = await new Promise<IncomingMessage>((resolve, reject) => {
      const send = dest.url.protocol === "https:" ? https : http
      req = send(dest.url, {
        method:"POST", agent:false, lookup:guardedLookup(dest),
        maxHeaderSize:16*1024, signal, headers:{...headers, "Content-Type":"application/json", Accept:"application/json",
          "Accept-Encoding":"identity", Connection:"close"},
      }, resolve)
      closed = new Promise<void>(done => req!.once("close",() => {
        // Some terminal paths (e.g. an unsolicited upgrade) do not emit a
        // response or an error. Never leave the wait for response unresolved.
        done(); reject(new Fault("PROVIDER_NETWORK"))
      }))
      req.once("upgrade",(_msg,socket) => { socket.destroy(); reject(new Fault("PROVIDER_PROTOCOL")) })
      req.once("error",reject)
      req.end(serialized)
    })
    active(signal)
    checkStatus(res)
    const cod = res.headers["content-encoding"], type = res.headers["content-type"]?.split(";")[0].trim().toLowerCase()
    if ((cod && cod.toLowerCase() !== "identity") || (type && !/^application\/(?:json|[a-z\d.+-]+\+json)$/.test(type))) throw new Fault("PROVIDER_PROTOCOL")
    const length = res.headers["content-length"]
    const bytes = length !== undefined ? Number(length) : RESPONSE_BYTES
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > RESPONSE_BYTES) throw new Fault("RESPONSE_LIMIT")
    const buf = Buffer.allocUnsafe(bytes)
    let count = 0
    for await (const chunk of res) {
      active(signal)
      if (!Buffer.isBuffer(chunk)) throw new Fault("PROVIDER_PROTOCOL")
      onBytes?.(chunk.byteLength)
      if (count + chunk.byteLength > bytes) throw new Fault("RESPONSE_LIMIT")
      chunk.copy(buf, count)
      count += chunk.byteLength
    }
    active(signal)
    if (!res.complete) throw new Fault("PROVIDER_PROTOCOL")
    try { return JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(buf.subarray(0,count))) }
    catch { throw new Fault("PROVIDER_PROTOCOL") }
  } catch (e) {
    throw networkFault(e, signal)
  } finally {
    res?.destroy()
    req?.destroy()
    await closed
  }
}
