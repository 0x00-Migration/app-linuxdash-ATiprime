/** System panels: machine info, accounts, installed applications. */
import os from 'node:os'
import { access, constants } from 'node:fs/promises'
import { join } from 'node:path'
import { ETC, PROC, cached, readText } from './util.ts'

function humanUptime(seconds: number): string {
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = Math.floor(seconds % 60)
  let text = ''
  if (days > 0) text += `${days} days `
  if (hours > 0) text += `${hours} hours `
  if (minutes > 0) text += `${minutes} minutes `
  if (days > 0 || hours > 0 || minutes > 0) text += 'and '
  return `${text}${rest} seconds`
}

export async function generalInfo(): Promise<Record<string, string>> {
  const release = await readText(`${ETC}/os-release`)
  const pretty = release?.match(/^PRETTY_NAME="?([^"\n]+)"?/m)?.[1] ?? 'Linux'
  const uptimeText = await readText(`${PROC}/uptime`)
  const seconds = Number(uptimeText?.trim().split(/\s+/)[0] ?? 0)
  return {
    OS: `${pretty} ${os.release()}`,
    Hostname: os.hostname(),
    Uptime: ` ${humanUptime(Number.isFinite(seconds) ? seconds : 0)}`,
    'Server Time': new Date().toString(),
  }
}

export async function userAccounts(): Promise<Record<string, string>[]> {
  const text = await readText(`${ETC}/passwd`)
  if (!text) return []
  return text
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const [user, , uid, , , home] = line.split(':')
      return { type: Number(uid) < 1000 ? 'system' : 'user', user, home }
    })
    .filter((row) => row.user)
}

interface UtmpRecord {
  type: number
  user: string
  line: string
  host: string
  time: number
}

function readUtmp(buffer: Buffer): UtmpRecord[] {
  const records: UtmpRecord[] = []
  const size = 384
  for (let offset = 0; offset + size <= buffer.length; offset += size) {
    const type = buffer.readInt16LE(offset)
    if (type !== 7) continue // USER_PROCESS
    const readString = (start: number, length: number): string => {
      const raw = buffer.subarray(offset + start, offset + start + length)
      const end = raw.indexOf(0)
      return raw.subarray(0, end < 0 ? raw.length : end).toString('utf8')
    }
    records.push({
      type,
      line: readString(8, 32),
      user: readString(44, 32),
      host: readString(76, 256),
      time: buffer.readInt32LE(offset + 340),
    })
  }
  return records
}

export async function loggedInUsers(): Promise<Record<string, string>[]> {
  let buffer: Buffer | null = null
  for (const path of ['/var/run/utmp', '/run/utmp']) {
    try {
      const { readFile } = await import('node:fs/promises')
      buffer = await readFile(path)
      break
    } catch {
      /* try the next one */
    }
  }
  if (!buffer) return []
  return readUtmp(buffer)
    .filter((record) => record.user)
    .map((record) => ({
      user: record.user,
      from: record.host || 'local',
      when: record.time ? new Date(record.time * 1000).toISOString().replace('T', ' ').slice(0, 19) : '',
    }))
}

const COMMON = [
  'php', 'node', 'mysql', 'mongo', 'vim', 'python3', 'python', 'ruby', 'java',
  'apache2', 'nginx', 'openssl', 'vsftpd', 'make', 'git', 'docker', 'bash',
]

async function which(name: string): Promise<string> {
  const dirs = (process.env.PATH ?? '').split(':').filter(Boolean)
  for (const dir of dirs) {
    const candidate = join(dir, name)
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      /* keep looking */
    }
  }
  return ''
}

export const commonApplications = cached(60_000, async (): Promise<Record<string, string | boolean>[]> => {
  const rows: Record<string, string | boolean>[] = []
  for (const name of COMMON) {
    const location = await which(name)
    rows.push({ binary: name, location, installed: location.length > 0 })
  }
  return rows
})
