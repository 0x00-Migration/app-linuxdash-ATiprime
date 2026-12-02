/** Disk panels: partitions (`df`) and device io (`/proc/diskstats`). */
import { statSync, statfsSync } from 'node:fs'
import { PROC, humanSize, readText, round } from './util.ts'

const PSEUDO = new Set([
  'proc', 'sysfs', 'devpts', 'cgroup', 'cgroup2', 'securityfs', 'debugfs', 'tracefs',
  'pstore', 'bpf', 'configfs', 'fusectl', 'mqueue', 'hugetlbfs', 'autofs', 'binfmt_misc',
  'rpc_pipefs', 'nsfs', 'efivarfs', 'fuse.gvfsd-fuse', 'fuse.portal', 'ramfs',
])

function unescapeMount(text: string): string {
  return text.replace(/\\([0-7]{3})/g, (_, octal: string) => String.fromCharCode(parseInt(octal, 8)))
}

/** Same columns as `df -Ph`: file_system, size, used, avail, used%, mounted. */
export async function diskPartitions(): Promise<Record<string, string>[]> {
  const text = await readText(`${PROC}/mounts`)
  if (!text) return []
  const seen = new Set<string>()
  const rows: Record<string, string>[] = []

  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/)
    if (parts.length < 3) continue
    const [device, rawMount, fstype] = parts
    const mounted = unescapeMount(rawMount)
    if (PSEUDO.has(fstype)) continue
    // tmpfs mounts inside /proc or /sys are kernel internals, `df` hides them too.
    if (mounted.startsWith('/proc/') || mounted.startsWith('/sys/')) continue
    if (seen.has(mounted)) continue

    // Bind-mounted files (`/etc/hosts`, `/etc/resolv.conf`, ...) are not
    // partitions, and the twelve duplicates they add to the panel are noise.
    try {
      if (!statSync(mounted).isDirectory()) continue
    } catch {
      continue
    }

    let stats: ReturnType<typeof statfsSync>
    try {
      stats = statfsSync(mounted)
    } catch {
      continue
    }
    const blockSize = Number(stats.bsize) || 0
    const size = Number(stats.blocks) * blockSize
    // Some fuse mounts answer -1 for blocks; there is nothing to show for them.
    if (!(size > 0)) continue
    const free = Math.max(0, Number(stats.bfree) * blockSize)
    const avail = Math.max(0, Number(stats.bavail) * blockSize)
    const used = Math.max(0, size - free)
    const usedPercent = used + avail > 0 ? Math.round((100 * used) / (used + avail)) : 0

    seen.add(mounted)
    rows.push({
      file_system: device,
      size: humanSize(size),
      used: humanSize(used),
      avail: humanSize(avail),
      'used%': `${usedPercent}%`,
      mounted,
    })
    if (rows.length >= 32) break
  }
  return rows
}

/** /proc/diskstats, raw counters, only devices that have done something. */
export async function ioStats(): Promise<Record<string, string>[]> {
  const text = await readText(`${PROC}/diskstats`)
  if (!text) return []
  const rows: Record<string, string>[] = []
  for (const line of text.split('\n')) {
    const fields = line.trim().split(/\s+/)
    if (fields.length < 14) continue
    const [, , name, reads, , , , writes, , , , inFlight, ioTime] = fields
    if (Number(reads) === 0 && Number(writes) === 0 && Number(inFlight) === 0 && Number(ioTime) === 0) continue
    rows.push({
      device: name,
      reads,
      writes,
      'in_prog.': inFlight,
      time: ioTime,
    })
    if (rows.length >= 40) break
  }
  return rows
}

export function diskUsedPercent(used: number, size: number): number {
  if (!size) return 0
  return round((100 * used) / size, 0)
}
