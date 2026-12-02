/** CPU panels: info, utilisation, temperature, load average. */
import os from 'node:os'
import { PROC, SYS, cached, listDir, readText, round, sleep } from './util.ts'

type CpuTimes = { idle: number; total: number }

async function readCpuTimes(): Promise<CpuTimes | null> {
  const text = await readText(`${PROC}/stat`)
  if (!text) return null
  const line = text.split('\n').find((row) => row.startsWith('cpu '))
  if (!line) return null
  const fields = line.trim().split(/\s+/).slice(1).map(Number)
  if (fields.length < 4) return null
  const total = fields.reduce((sum, value) => sum + (Number.isFinite(value) ? value : 0), 0)
  // idle + iowait
  const idle = (fields[3] ?? 0) + (fields[4] ?? 0)
  return { idle, total }
}

export async function cpuUtilization(): Promise<number> {
  const first = await readCpuTimes()
  if (!first) return 0
  await sleep(400)
  const second = await readCpuTimes()
  if (!second) return 0
  const totalDelta = second.total - first.total
  const idleDelta = second.idle - first.idle
  if (totalDelta <= 0) return 0
  return round(Math.max(0, Math.min(100, (100 * (totalDelta - idleDelta)) / totalDelta)), 0)
}

export async function cpuInfo(): Promise<Record<string, string>> {
  const text = await readText(`${PROC}/cpuinfo`)
  if (!text) return {}
  const blocks = text.split(/\n\s*\n/).filter((block) => block.trim().length > 0)
  const read = (key: string): string | undefined => {
    for (const line of text.split('\n')) {
      const index = line.indexOf(':')
      if (index > 0 && line.slice(0, index).trim() === key) return line.slice(index + 1).trim()
    }
    return undefined
  }

  const cpus = blocks.length || 1
  const model = read('model name') ?? read('Processor') ?? read('Hardware') ?? 'unknown'
  const threadsPerCore = read('siblings') && read('cpu cores')
    ? Math.max(1, Math.round(Number(read('siblings')) / Math.max(1, Number(read('cpu cores')))))
    : 1
  const coresPerSocket = Number(read('cpu cores') ?? cpus) || cpus
  const sockets = Math.max(1, Math.round(cpus / (coresPerSocket * threadsPerCore)))

  const info: Record<string, string> = {
    Architecture: os.arch() === 'x64' ? 'x86_64' : os.arch(),
    'Byte Order': os.endianness() === 'LE' ? 'Little Endian' : 'Big Endian',
    'CPU(s)': String(cpus),
    'Thread(s) per core': String(threadsPerCore),
    'Core(s) per socket': String(coresPerSocket),
    'Socket(s)': String(Number.isFinite(sockets) ? sockets : 1),
    'Vendor ID': read('vendor_id') ?? read('CPU implementer') ?? 'unknown',
    'Model name': model,
    'CPU MHz': read('cpu MHz') ?? read('clock') ?? '',
    'CPU max MHz': (await readText(`${SYS}/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq`))?.trim()
      ? String(Math.round(Number((await readText(`${SYS}/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq`))?.trim()) / 1000))
      : '',
    BogoMIPS: read('BogoMIPS') ?? '',
  }

  for (const [key, name] of [
    ['index0', 'L1d cache'],
    ['index1', 'L1i cache'],
    ['index2', 'L2 cache'],
    ['index3', 'L3 cache'],
  ] as const) {
    const size = (await readText(`${SYS}/devices/system/cpu/cpu0/cache/${key}/size`))?.trim()
    if (size) info[name] = size
  }

  const flags = read('flags') ?? read('Features') ?? ''
  if (/\b(vmx|svm)\b/.test(flags)) info.Virtualization = 'VT-x'
  if (read('hypervisor vendor')) {
    info['Hypervisor vendor'] = read('hypervisor vendor') as string
    info['Virtualization type'] = read('virtualization type') ?? 'full'
  }
  if (flags) info.Flags = flags
  for (const key of Object.keys(info)) if (!info[key]) delete info[key]
  return info
}

/** The panel draws a plain number; `[]` when nothing reports a temperature. */
export async function cpuTemp(): Promise<number | never[]> {
  const zones = (await listDir(`${SYS}/class/thermal`)).filter((name) => name.startsWith('thermal_zone')).sort()
  const values: number[] = []
  for (const zone of zones) {
    const raw = (await readText(`${SYS}/class/thermal/${zone}/temp`))?.trim()
    if (!raw) continue
    const value = Number(raw)
    if (!Number.isFinite(value)) continue
    values.push(Math.round(value > 1000 ? value / 1000 : value))
  }
  if (values.length === 0) return []
  return Math.max(...values)
}

export async function loadAvg(): Promise<Record<string, number> | Record<string, never>> {
  const text = await readText(`${PROC}/loadavg`)
  if (!text) return {}
  const [one, five, fifteen] = text.trim().split(/\s+/).map(Number)
  const cores = Math.max(1, os.cpus().length)
  return {
    '1_min_avg': round((100 * one) / cores, 1),
    '5_min_avg': round((100 * five) / cores, 1),
    '15_min_avg': round((100 * fifteen) / cores, 1),
  }
}

export const cpuInfoCached = cached(30_000, cpuInfo)
