/** Network panels: per-interface counters and rates, addresses, connections, ARP. */
import os from 'node:os'
import { PROC, cached, readText, round, sleep } from './util.ts'

interface DevCounters {
  rx: number
  tx: number
}

async function readNetDev(): Promise<Map<string, DevCounters>> {
  const text = await readText(`${PROC}/net/dev`)
  const counters = new Map<string, DevCounters>()
  if (!text) return counters
  for (const line of text.split('\n').slice(2)) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    const name = line.slice(0, index).trim()
    const fields = line.slice(index + 1).trim().split(/\s+/).map(Number)
    if (fields.length < 16) continue
    counters.set(name, { rx: fields[0], tx: fields[8] })
  }
  return counters
}

/** `[{ interface, tx, rx }]` in bytes, like `bandwidth`. */
export async function bandwidth(): Promise<Record<string, string | number>[]> {
  const counters = await readNetDev()
  const rows: Record<string, string | number>[] = []
  for (const [name, { rx, tx }] of counters) {
    rows.push({ interface: name, tx, rx })
  }
  return rows
}

let previous: { at: number; counters: Map<string, DevCounters> } | null = null
let lastRates: { down: Record<string, number>; up: Record<string, number> } = { down: {}, up: {} }

async function sampleRates(): Promise<{ down: Record<string, number>; up: Record<string, number> }> {
  if (!previous) {
    // First request: wait a moment so the panel gets real numbers at once instead
    // of an empty chart, then measure over the elapsed time below.
    previous = { at: Date.now(), counters: await readNetDev() }
    await sleep(450)
  }
  const now = Date.now()
  const counters = await readNetDev()
  const seconds = (now - previous.at) / 1000
  if (seconds < 0.3) return lastRates
  const down: Record<string, number> = {}
  const up: Record<string, number> = {}
  for (const [name, current] of counters) {
    const before = previous.counters.get(name)
    if (!before) continue
    down[name] = Math.max(0, Math.round((current.rx - before.rx) / 1024 / seconds))
    up[name] = Math.max(0, Math.round((current.tx - before.tx) / 1024 / seconds))
  }
  previous = { at: now, counters }
  lastRates = { down, up }
  return lastRates
}

/** KB/s per interface — objects because the panel draws one line per interface. */
export async function downloadTransferRate(): Promise<Record<string, number>> {
  return (await sampleRates()).down
}

export async function uploadTransferRate(): Promise<Record<string, number>> {
  return (await sampleRates()).up
}

export const bandwidthCached = cached(900, bandwidth)

function formatIpv4(hex: string): string {
  // /proc/net/tcp writes little-endian hex
  const value = Number.parseInt(hex, 16) >>> 0
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff].join('.')
}

/** 32 hex chars: four 32-bit words, each stored little-endian. */
function formatIpv6(hex: string): string {
  const groups: string[] = []
  for (let word = 0; word < 4; word += 1) {
    const chunk = hex.slice(word * 8, word * 8 + 8)
    if (chunk.length !== 8) return hex
    const bytes = chunk.match(/../g) ?? []
    const bigEndian = bytes.reverse().join('')
    groups.push(bigEndian.slice(0, 4), bigEndian.slice(4, 8))
  }

  const values = groups.map((group) => parseInt(group, 16))
  let bestStart = -1
  let bestLength = 0
  let runStart = -1
  let runLength = 0
  values.forEach((value, index) => {
    if (value === 0) {
      if (runStart < 0) {
        runStart = index
        runLength = 1
      } else {
        runLength += 1
      }
    } else {
      if (runLength > bestLength) {
        bestStart = runStart
        bestLength = runLength
      }
      runStart = -1
      runLength = 0
    }
  })
  if (runLength > bestLength) {
    bestStart = runStart
    bestLength = runLength
  }

  const parts = values.map((value) => value.toString(16))
  if (bestLength < 2) return parts.join(':')
  const head = parts.slice(0, bestStart).join(':')
  const tail = parts.slice(bestStart + bestLength).join(':')
  return `${head}::${tail}`
}

function formatAddress(hex: string): string {
  const [address, portHex] = hex.split(':')
  const port = Number.parseInt(portHex, 16)
  if (address.length === 8) return `${formatIpv4(address)}:${port}`
  if (address.length === 32) return `[${formatIpv6(address)}]:${port}`
  return `${address}:${port}`
}

export const ipAddresses = cached(10_000, async (): Promise<Record<string, string>[]> => {
  const rows: Record<string, string>[] = []
  const interfaces = os.networkInterfaces()
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const address of addresses ?? []) {
      if (address.family !== 'IPv4' || address.internal) continue
      rows.push({ interface: name, ip: address.address })
    }
  }
  rows.push({ interface: 'external', ip: 'none' })
  return rows
})

export async function networkConnections(): Promise<Record<string, number | string>[] | never[]> {
  const tables = ['tcp', 'tcp6', 'udp', 'udp6']
  const counts = new Map<string, number>()
  let found = false

  for (const table of tables) {
    const text = await readText(`${PROC}/net/${table}`)
    if (!text) continue
    found = true
    for (const line of text.split('\n').slice(1)) {
      const fields = line.trim().split(/\s+/)
      if (fields.length < 4) continue
      const remote = fields[2]
      if (!remote || remote.endsWith(':0000')) continue
      if (remote.startsWith('00000000:') || remote.startsWith('00000000000000000000000000000000:')) continue
      const address = formatAddress(remote)
      counts.set(address, (counts.get(address) ?? 0) + 1)
    }
  }

  if (!found) return []
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 100)
    .map(([address, connections]) => ({ connections, address }))
}

export async function arpCache(): Promise<Record<string, string>[]> {
  const text = await readText(`${PROC}/net/arp`)
  if (!text) return []
  return text
    .split('\n')
    .slice(1)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const [addr, hwType, flags, hwAddr, mask, device] = line.trim().split(/\s+/)
      return { addr, hw_type: hwType, 'hw_addr.': hwAddr, mask, device, flags }
    })
    .filter((row) => row.addr)
}

export function toKbps(bytes: number, seconds: number): number {
  if (seconds <= 0) return 0
  return round((bytes / 1024) / seconds, 0)
}
