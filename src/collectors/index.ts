/**
 * Module registry: the names are the ones `linuxDash.min.js` asks for. Each entry
 * answers with valid JSON in the shape the matching panel draws.
 */
import { PROC, readText } from './util.ts'
import { cpuInfoCached, cpuTemp, cpuUtilization, loadAvg } from './cpu.ts'
import { currentRam, memoryInfo, swapUsage } from './memory.ts'
import { diskPartitions, ioStats } from './disk.ts'
import {
  arpCache,
  bandwidthCached,
  downloadTransferRate,
  ipAddresses,
  networkConnections,
  uploadTransferRate,
} from './network.ts'
import { cpuIntensiveProcesses, ramIntensiveProcesses } from './processes.ts'
import { commonApplications, generalInfo, loggedInUsers, userAccounts } from './system.ts'
import {
  cronHistory,
  dockerProcesses,
  internetSpeed,
  memcached,
  ping,
  pm2Stats,
  recentAccountLogins,
  redis,
  scheduledCrons,
} from './extra.ts'

type Collector = () => Promise<unknown>

const registry: Record<string, Collector> = {
  // system
  general_info: generalInfo,
  cpu_info: cpuInfoCached,
  cpu_utilization: cpuUtilization,
  cpu_temp: cpuTemp,
  load_avg: loadAvg,
  current_ram: currentRam,
  memory_info: memoryInfo,
  swap: swapUsage,
  disk_partitions: diskPartitions,
  disk_usage: diskPartitions,
  io_stats: ioStats,
  uptime: async () => {
    const text = await readText(`${PROC}/uptime`)
    return { uptime: Number(text?.trim().split(/\s+/)[0] ?? 0) }
  },

  // processes
  cpu_intensive_processes: cpuIntensiveProcesses,
  ram_intensive_processes: ramIntensiveProcesses,

  // network
  bandwidth: bandwidthCached,
  download_transfer_rate: downloadTransferRate,
  upload_transfer_rate: uploadTransferRate,
  ip_addresses: ipAddresses,
  network_connections: networkConnections,
  arp_cache: arpCache,

  // accounts and applications
  user_accounts: userAccounts,
  logged_in_users: loggedInUsers,
  recent_account_logins: recentAccountLogins,
  common_applications: commonApplications,

  // optional panels, empty when the tool behind them is missing
  scheduled_crons: scheduledCrons,
  cron_history: cronHistory,
  docker_processes: dockerProcesses,
  pm2_stats: pm2Stats,
  redis,
  memcached,
  ping,
  internet_speed: internetSpeed,
}

export const moduleNames = Object.keys(registry).sort()

/** Panels that draw a list, and so need `[]` rather than `{}` when a source fails. */
const ARRAY_MODULES = new Set([
  'arp_cache',
  'bandwidth',
  'common_applications',
  'cpu_intensive_processes',
  'disk_partitions',
  'disk_usage',
  'docker_processes',
  'io_stats',
  'ip_addresses',
  'logged_in_users',
  'network_connections',
  'ping',
  'pm2_stats',
  'ram_intensive_processes',
  'recent_account_logins',
  'scheduled_crons',
  'cron_history',
  'swap',
  'user_accounts',
])

/**
 * Never rejects: a broken source answers with the empty value its panel expects,
 * so one failing panel cannot take the page down.
 */
export async function collect(name: string): Promise<unknown> {
  const collector = registry[name]
  if (!collector) {
    const { runBashModule } = await import('./extra.ts')
    const text = await runBashModule(name)
    if (text) {
      try {
        return JSON.parse(text)
      } catch {
        /* fall through */
      }
    }
    return { error: 'unknown_module', module: name }
  }
  try {
    return await collector()
  } catch (error) {
    const fallback = ARRAY_MODULES.has(name) ? [] : {}
    return Object.assign(
      Array.isArray(fallback) ? (fallback as unknown[]) : {},
      { error: error instanceof Error ? error.message : String(error) },
    )
  }
}
