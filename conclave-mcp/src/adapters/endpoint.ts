import { lookup } from "node:dns"
import { BlockList, isIP } from "node:net"
import type { LookupFunction } from "node:net"
import { Fault } from "../policy.ts"

function ranges(entries: readonly [string, number][]) {
  const list = new BlockList()
  for (const [ip, prefix] of entries) list.addSubnet(ip, prefix, isIP(ip) === 4 ? "ipv4" : "ipv6")
  return list
}

const privateNet = ranges([["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["fc00::", 7]])
const loopback = ranges([["127.0.0.0", 8], ["::1", 128]])
const special = ranges([
  ["0.0.0.0", 8], ["100.64.0.0", 10], ["169.254.0.0", 16], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4],
  ["240.0.0.0", 4], ["168.63.129.16", 32], ["fd00:ec2::254", 128], ["fd20:ce::254",128],
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
])
const globalV6 = ranges([["2000::", 3]])
const bare = (host: string) => host.replace(/^\[|\]$/g, "")
const has = (list: BlockList, ip: string) => list.check(ip, isIP(ip) === 4 ? "ipv4" : "ipv6")
const explicitLoopback = (host: string) => host === "localhost" || (isIP(host) !== 0 && has(loopback, host))
const metadataNames = new Set(["metadata", "metadata.google.internal", "instance-data", "instance-data.ec2.internal", "metadata.azure.internal"])

export type Destination = Readonly<{ url: URL; allowPrivateNetwork: boolean }>

/** Validate the exact connection address, not a DNS preflight followed by an unchecked lookup. */
export function allowedAddress(ip: string, dest: Destination): boolean {
  const host = bare(dest.url.hostname), family = isIP(ip)
  if (!family || ip.includes("%") || has(special, ip)) return false
  // No IPv4-mapped public/private address, NAT64, tunnels, link-local or multicast route.
  if (family === 6 && !has(globalV6, ip) && !ip.toLowerCase().startsWith("fc") &&
      !ip.toLowerCase().startsWith("fd") && ip !== "::1") return false
  if (explicitLoopback(host)) return has(loopback, ip)
  if (dest.url.protocol !== "https:") return false
  if (has(loopback, ip) || has(privateNet, ip)) return dest.allowPrivateNetwork
  return true
}

export function destination(endpoint: string, allowPrivateNetwork = false, field = "endpoint"): Destination {
  const invalid = (reason: string) => new Fault("INVALID_CONFIG", { detail: `${field} ${reason}` })
  const shape = "must be an absolute http(s) URL without credentials, query, fragment or spaces"
  if (typeof endpoint !== "string" || endpoint.length > 2048 || /[?#\\\u0000-\u0020\u007f]/.test(endpoint) ||
      !/^https?:\/\//i.test(endpoint) || endpoint.split("://")[1]?.split("/")[0]?.includes("@")) throw invalid(shape)
  let url: URL
  try { url = new URL(endpoint) } catch { throw invalid(shape) }
  const host = bare(url.hostname)
  if (!host || url.username || url.password) throw invalid(shape)
  if (metadataNames.has(host.replace(/\.$/, ""))) throw invalid("is a cloud metadata service")
  if (url.protocol !== "https:" && !explicitLoopback(host)) throw invalid("must use https; http is only for localhost")
  const dest = { url, allowPrivateNetwork }
  if (isIP(host) && !allowedAddress(host, dest)) throw invalid("is a reserved address, or a private one without allowPrivateNetwork")
  return dest
}

export function privateWarning(dest: Destination) {
  return dest.allowPrivateNetwork || explicitLoopback(bare(dest.url.hostname))
}

export function guardedLookup(dest: Destination): LookupFunction {
  return (host, options, done) => {
    // The answers here are handed directly to the socket: TLS still uses the original
    // hostname. Mixed public/private answer sets fail closed; no second DNS lookup.
    lookup(host, { all: true, family: options.family, order: "ipv4first" }, (error, rows) => {
      if (error) return done(error, "")
      if (!rows.length || !rows.every(row => allowedAddress(row.address, dest))) return done(new Fault("PROVIDER_PROTOCOL"), "")
      if (options.all) return done(null, rows)
      done(null, rows[0].address, rows[0].family)
    })
  }
}
