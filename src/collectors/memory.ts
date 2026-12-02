/** Memory panels: used RAM, the raw /proc/meminfo read-out, swap. */
import { PROC, readText, round } from './util.ts'

function parseMeminfo(text: string): Map<string, number> {
  const values = new Map<string, number>()
  for (const line of text.split('\n')) {
    const match = line.match(/^(\w+):\s+(\d+)/)
    if (match) values.set(match[1], Number(match[2]))
  }
  return values
}

async function readMeminfo(): Promise<Map<string, number>> {
  const text = await readText(`${PROC}/meminfo`)
  return text ? parseMeminfo(text) : new Map()
}

/** `{ total, used, available }` in MB — what the RAM chart draws. */
export async function currentRam(): Promise<Record<string, number> | Record<string, never>> {
  const values = await readMeminfo()
  const total = values.get('MemTotal')
  if (!total) return {}
  const available =
    values.get('MemAvailable') ??
    (values.get('MemFree') ?? 0) + (values.get('Buffers') ?? 0) + (values.get('Cached') ?? 0)
  return {
    total: Math.round(total / 1024),
    used: Math.round((total - available) / 1024),
    available: Math.round(available / 1024),
  }
}

/** Every line of /proc/meminfo as `key: " 1234 kB"`, the shape `free` users expect. */
export async function memoryInfo(): Promise<Record<string, string> | Record<string, never>> {
  const text = await readText(`${PROC}/meminfo`)
  if (!text) return {}
  const info: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const index = line.indexOf(':')
    if (index <= 0) continue
    info[line.slice(0, index).trim()] = line.slice(index + 1).replace(/\s+$/, '')
  }
  return info
}

export async function swapUsage(): Promise<Record<string, string>[]> {
  const text = await readText(`${PROC}/swaps`)
  if (!text) return []
  const rows = text.split('\n').slice(1).filter((line) => line.trim().length > 0)
  return rows.map((line) => {
    const [filename, type, size, used, priority] = line.trim().split(/\s+/)
    return { filename, type, size, used, priority }
  })
}

export function ramPercent(usedKb: number, totalKb: number): number {
  if (!totalKb) return 0
  return round((100 * usedKb) / totalKb, 1)
}
