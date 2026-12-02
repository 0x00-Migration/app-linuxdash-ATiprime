/** Small helpers shared by the collectors. Nothing here writes to disk. */
import { readFile, readdir } from 'node:fs/promises'

/** `/proc` and `/sys`, overridable to test against a captured tree. */
export const PROC = process.env.LINUXDASH_PROC || '/proc'
export const SYS = process.env.LINUXDASH_SYS || '/sys'
export const ETC = process.env.LINUXDASH_ETC || '/etc'

export async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch {
    return null
  }
}

export async function listDir(path: string): Promise<string[]> {
  try {
    return await readdir(path)
  } catch {
    return []
  }
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Keeps a value for `ms` so two modules asking at once share one sample. */
export function cached<T>(ms: number, load: () => Promise<T>): () => Promise<T> {
  let at = 0
  let value: T | undefined
  let running: Promise<T> | null = null
  return async () => {
    if (value !== undefined && Date.now() - at < ms) return value
    if (running) return running
    running = load()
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
}

/** 1234567 -> "1.2G", 512000 -> "500M": the `df -h` shapes the disk panel parses. */
export function humanSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0'
  const units = ['B', 'K', 'M', 'G', 'T', 'P']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  const text = value >= 10 || unit === 0 ? String(Math.round(value)) : value.toFixed(1).replace(/\.0$/, '')
  return `${text}${units[unit]}`
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

export function round(value: number, digits = 2): number {
  if (!Number.isFinite(value)) return 0
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** `/etc/passwd` uid -> name, so process rows can show a user. */
export const userNames = cached(30_000, async (): Promise<Record<string, string>> => {
  const text = await readText(`${ETC}/passwd`)
  const names: Record<string, string> = {}
  if (!text) return names
  for (const line of text.split('\n')) {
    const parts = line.split(':')
    if (parts.length >= 3) names[parts[2]] = parts[0]
  }
  return names
})

/** Total memory in kB, used for percentages. */
export const memTotalKb = cached(10_000, async (): Promise<number> => {
  const text = await readText(`${PROC}/meminfo`)
  const match = text?.match(/^MemTotal:\s+(\d+)/m)
  return match ? Number(match[1]) : 0
})
