/**
 * The three panels this app adds on top of upstream linux-dash: threshold
 * alerts, the listening ports, and disk throughput. They are served from
 * `/api/live` and drawn by `public/extras.js`.
 */
import { existsSync } from 'node:fs'
import { cpuUtilization } from './cpu.ts'
import { currentRam } from './memory.ts'
import { readdir, readlink } from 'node:fs/promises'
import { PROC, SYS, humanSize, readText, round } from './util.ts'
import { diskPartitions } from './disk.ts'

export type AlertLevel = 'ok' | 'warn' | 'critical'

export interface AlertItem {
  key: string
  label: string
  value: string
  level: AlertLevel
  detail: string
}

export interface AlertReport {
  level: AlertLevel
  checked: number
  items: AlertItem[]
}

function worse(a: AlertLevel, b: AlertLevel): AlertLevel {
  const rank = { ok: 0, warn: 1, critical: 2 }
  return rank[a] >= rank[b] ? a : b
}

async function coreCount(): Promise<number> {
  const text = await readText(`${PROC}/stat`)
  if (!text) return 1
  const cores = text.split('\n').filter((line) => /^cpu\d+\s/.test(line)).length
  return Math.max(1, cores)
}

/** Memory, load and disk against fixed thresholds — what an operator would page on. */
export async function alerts(): Promise<AlertReport> {
  const items: AlertItem[] = []

  const meminfo = await readText(`${PROC}/meminfo`)
  const total = Number(meminfo?.match(/^MemTotal:\s+(\d+)/m)?.[1] ?? 0)
  const available = Number(meminfo?.match(/^MemAvailable:\s+(\d+)/m)?.[1] ?? 0)
  if (total > 0) {
    const usedPercent = Math.round((100 * (total - available)) / total)
    items.push({
      key: 'memory',
      label: 'Memory',
      value: `${usedPercent} %`,
      level: usedPercent >= 95 ? 'critical' : usedPercent >= 85 ? 'warn' : 'ok',
      detail: `${humanSize((total - available) * 1024)} of ${humanSize(total * 1024)} used`,
    })
  }

  const loadavg = await readText(`${PROC}/loadavg`)
  const load1 = Number(loadavg?.trim().split(/\s+/)[0] ?? 0)
  const cores = await coreCount()
  if (Number.isFinite(load1)) {
    const perCore = round(load1 / cores, 2)
    items.push({
      key: 'load',
      label: 'Load (1 min)',
      value: String(perCore),
      level: perCore >= 2 ? 'critical' : perCore >= 1 ? 'warn' : 'ok',
      detail: `${round(load1, 2)} over ${cores} cores`,
    })
  }

  const partitions = await diskPartitions()
  const tightest = partitions
    .map((row) => ({ mounted: row.mounted, used: Number.parseInt(row['used%'] ?? '0', 10) }))
    .sort((a, b) => b.used - a.used)[0]
  if (tightest) {
    items.push({
      key: 'disk',
      label: 'Disk',
      value: `${tightest.used} %`,
      level: tightest.used >= 95 ? 'critical' : tightest.used >= 85 ? 'warn' : 'ok',
      detail: `${tightest.mounted} is the fullest mount`,
    })
  }

  const swapText = await readText(`${PROC}/meminfo`)
  const swapTotal = Number(swapText?.match(/^SwapTotal:\s+(\d+)/m)?.[1] ?? 0)
  const swapFree = Number(swapText?.match(/^SwapFree:\s+(\d+)/m)?.[1] ?? 0)
  if (swapTotal > 0) {
    const swapPercent = Math.round((100 * (swapTotal - swapFree)) / swapTotal)
    items.push({
      key: 'swap',
      label: 'Swap',
      value: `${swapPercent} %`,
      level: swapPercent >= 50 ? 'warn' : 'ok',
      detail: `${humanSize((swapTotal - swapFree) * 1024)} of ${humanSize(swapTotal * 1024)} used`,
    })
  }

  let level: AlertLevel = 'ok'
  for (const item of items) level = worse(level, item.level)
  return { level, checked: items.length, items }
}

/* --------------------------------------------------------------------- ports */

export interface PortRow {
  protocol: string
  address: string
  port: number
  process: string
  pid: string
}

function hexAddress(hex: string): string {
  if (hex.length === 8) {
    const value = Number.parseInt(hex, 16) >>> 0
    return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff].join('.')
  }
  return '::'
}

/** inode -> "pid/comm", so a listening socket can name its process. */
async function socketOwners(): Promise<Map<string, { pid: string; comm: string }>> {
  const owners = new Map<string, { pid: string; comm: string }>()
  let pids: string[] = []
  try {
    pids = (await readdir(PROC)).filter((name) => /^\d+$/.test(name))
  } catch {
    return owners
  }
  for (const pid of pids) {
    let fds: string[] = []
    try {
      fds = await readdir(`${PROC}/${pid}/fd`)
    } catch {
      continue
    }
    let comm = ''
    for (const fd of fds) {
      let target = ''
      try {
        target = await readlink(`${PROC}/${pid}/fd/${fd}`)
      } catch {
        continue
      }
      const match = target.match(/^socket:\[(\d+)\]$/)
      if (!match) continue
      if (!comm) {
        comm = (await readText(`${PROC}/${pid}/comm`))?.trim() || '?'
      }
      owners.set(match[1], { pid, comm })
    }
  }
  return owners
}

const ownersCached = (() => {
  let at = 0
  let value = new Map<string, { pid: string; comm: string }>()
  let running: Promise<Map<string, { pid: string; comm: string }>> | null = null
  return async () => {
    if (at && Date.now() - at < 4000) return value
    if (running) return running
    running = socketOwners()
      .then((result) => {
        value = result
        at = Date.now()
        return result
      })
      .finally(() => {
        running = null
      })
    return running
  }
})()

/** Listening TCP sockets, the way `ss -ltnp` would list them. */
export async function listeningPorts(): Promise<PortRow[]> {
  const owners = await ownersCached()
  const rows: PortRow[] = []
  const seen = new Set<string>()

  for (const [file, protocol] of [
    ['tcp', 'tcp'],
    ['tcp6', 'tcp6'],
  ]) {
    const text = await readText(`${PROC}/net/${file}`)
    if (!text) continue
    for (const line of text.split('\n').slice(1)) {
      const parts = line.trim().split(/\s+/)
      if (parts.length < 10) continue
      if (parts[3] !== '0A') continue // TCP_LISTEN
      const [hexAddressPart, hexPort] = parts[1].split(':')
      const port = Number.parseInt(hexPort ?? '', 16)
      if (!Number.isFinite(port)) continue
      const inode = parts[9]
      const owner = owners.get(inode)
      const key = `${protocol}:${port}:${parts[1]}`
      if (seen.has(key)) continue
      seen.add(key)
      rows.push({
        protocol,
        address: hexAddress(hexAddressPart ?? ''),
        port,
        process: owner?.comm ?? '',
        pid: owner?.pid ?? '',
      })
    }
  }

  return rows.sort((a, b) => a.port - b.port).slice(0, 40)
}

/* -------------------------------------------------------------------- disk io */

export interface IoRow {
  device: string
  read: string
  write: string
  readKbps: number
  writeKbps: number
}

interface Counters {
  at: number
  values: Map<string, { read: number; write: number }>
}

let previousIo: Counters | null = null

async function readDiskstats(): Promise<Map<string, { read: number; write: number }>> {
  const text = await readText(`${PROC}/diskstats`)
  const values = new Map<string, { read: number; write: number }>()
  if (!text) return values
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 10) continue
    const device = parts[2]
    // Whole disks only: `/sys/block` has no entry for a partition.
    if (!existsSync(`${SYS}/block/${device}`)) continue
    const sectorsRead = Number(parts[5])
    const sectorsWritten = Number(parts[9])
    if (!Number.isFinite(sectorsRead) || !Number.isFinite(sectorsWritten)) continue
    values.set(device, { read: sectorsRead * 512, write: sectorsWritten * 512 })
  }
  return values
}

/** Bytes per second per whole disk, sampled between two calls. */
export async function diskIo(): Promise<IoRow[]> {
  const now = Date.now()
  const current = await readDiskstats()
  const before = previousIo
  previousIo = { at: now, values: current }
  if (!before) return []

  const seconds = (now - before.at) / 1000
  if (seconds <= 0) return []

  const rows: IoRow[] = []
  for (const [device, counters] of current) {
    // ram/loop/dm/md devices are kernel bookkeeping, not real disks
    if (/^(ram|loop|zram|dm-|sr|md|pmem)/.test(device)) continue
    const old = before.values.get(device)
    if (!old) continue
    const readKbps = Math.max(0, (counters.read - old.read) / 1024 / seconds)
    const writeKbps = Math.max(0, (counters.write - old.write) / 1024 / seconds)
    rows.push({
      device,
      readKbps: Math.round(readKbps),
      writeKbps: Math.round(writeKbps),
      read: `${Math.round(readKbps)} KB/s`,
      write: `${Math.round(writeKbps)} KB/s`,
    })
  }
  return rows.sort((a, b) => b.readKbps + b.writeKbps - (a.readKbps + a.writeKbps)).slice(0, 6)
}

/* ------------------------------------------------------------------ aggregate */

export async function live(): Promise<{
  at: string
  alerts: AlertReport
  ports: PortRow[]
  io: IoRow[]
  sample: { cpu: number; mem: number }
}> {
  const [alertReport, ports, io, cpu, ram] = await Promise.all([
    alerts(),
    listeningPorts(),
    diskIo(),
    cpuUtilization(),
    currentRam(),
  ])
  const total = Number(ram.total ?? 0)
  const used = Number(ram.used ?? 0)
  const mem = total > 0 ? Math.round((used / total) * 100) : 0
  return { at: new Date().toISOString(), alerts: alertReport, ports, io, sample: { cpu: Math.round(cpu), mem } }
}
