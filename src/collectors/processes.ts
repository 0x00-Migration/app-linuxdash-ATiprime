/** Process panels: the busiest by CPU and by RAM, read from /proc/<pid>/. */
import os from 'node:os'
import { PROC, cached, listDir, memTotalKb, readText, round, sleep, userNames } from './util.ts'

const PAGE_SIZE = 4096
const MAX_ROWS = 15

interface ProcStat {
  pid: number
  comm: string
  ticks: number
  rssKb: number
  vsize: number
}

async function readTotalTicks(): Promise<number> {
  const text = await readText(`${PROC}/stat`)
  const line = text?.split('\n').find((row) => row.startsWith('cpu '))
  if (!line) return 0
  return line
    .trim()
    .split(/\s+/)
    .slice(1)
    .reduce((sum, value) => sum + (Number(value) || 0), 0)
}

async function readProcStat(pid: number): Promise<ProcStat | null> {
  const text = await readText(`${PROC}/${pid}/stat`)
  if (!text) return null
  const open = text.indexOf('(')
  const close = text.lastIndexOf(')')
  if (open < 0 || close < 0) return null
  const comm = text.slice(open + 1, close)
  const fields = text.slice(close + 1).trim().split(/\s+/)
  const utime = Number(fields[11]) || 0
  const stime = Number(fields[12]) || 0
  const vsize = Number(fields[20]) || 0
  const rssPages = Number(fields[21]) || 0
  return { pid, comm, ticks: utime + stime, rssKb: (rssPages * PAGE_SIZE) / 1024, vsize }
}

interface Row {
  pid: number
  user: string
  cpu: number
  mem: number
  rss: number
  vsz: number
  cmd: string
}

async function describe(pid: number, comm: string): Promise<{ user: string; cmd: string }> {
  const status = await readText(`${PROC}/${pid}/status`)
  const uid = status?.match(/^Uid:\s+(\d+)/m)?.[1] ?? ''
  const names = await userNames()
  const cmdline = (await readText(`${PROC}/${pid}/cmdline`)) ?? ''
  const full = cmdline.replace(/\0/g, ' ').trim() || comm
  const cmd = full.length > 160 ? `${full.slice(0, 159)}…` : full
  return { user: names[uid] ?? (uid || 'unknown'), cmd }
}

const scan = cached(900, async (): Promise<Row[]> => {
  const firstTotal = await readTotalTicks()
  const first = new Map<number, ProcStat>()
  for (const name of await listDir(PROC)) {
    if (!/^\d+$/.test(name)) continue
    const pid = Number(name)
    const stat = await readProcStat(pid)
    if (stat) first.set(pid, stat)
  }

  await sleep(400)

  const secondTotal = await readTotalTicks()
  const totalDelta = secondTotal - firstTotal
  const cores = Math.max(1, os.cpus().length)
  const memTotal = await memTotalKb()
  const rows: Row[] = []

  for (const [pid, before] of first) {
    const after = await readProcStat(pid)
    if (!after) continue
    const { user, cmd } = await describe(pid, after.comm)
    const cpu = totalDelta > 0 ? round((100 * (after.ticks - before.ticks) * cores) / totalDelta, 1) : 0
    rows.push({
      pid,
      user,
      cpu: Math.max(0, cpu),
      mem: memTotal > 0 ? round((100 * after.rssKb) / memTotal, 1) : 0,
      rss: Math.round(after.rssKb),
      vsz: after.vsize,
      cmd,
    })
  }
  return rows
})

/** `[{ pid, user, "cpu%", rss, vsz, cmd }]`, busiest first. */
export async function cpuIntensiveProcesses(): Promise<Record<string, string | number>[]> {
  const rows = await scan()
  return rows
    .slice()
    .sort((a, b) => b.cpu - a.cpu || b.rss - a.rss)
    .slice(0, MAX_ROWS)
    .map((row) => ({
      pid: row.pid,
      user: row.user,
      'cpu%': row.cpu,
      'mem%': row.mem,
      rss: row.rss,
      vsz: row.vsz,
      cmd: row.cmd,
    }))
}

/** `[{ pid, user, "mem%", rss, vsz, cmd }]`, heaviest first. */
export async function ramIntensiveProcesses(): Promise<Record<string, string | number>[]> {
  const rows = await scan()
  return rows
    .slice()
    .sort((a, b) => b.rss - a.rss)
    .slice(0, MAX_ROWS)
    .map((row) => ({
      pid: row.pid,
      user: row.user,
      'mem%': row.mem,
      rss: row.rss,
      vsz: row.vsz,
      cmd: row.cmd,
    }))
}
