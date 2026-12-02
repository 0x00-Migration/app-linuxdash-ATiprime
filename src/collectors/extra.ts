/**
 * Panels with no /proc source of their own.
 *
 * Each one first tries the upstream `linux_json_api.sh` (kept in `vendor/linux-dash`
 * for the MIT licence and as a fallback), then answers with an empty result of the
 * right shape so the page hides the panel instead of failing to parse.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))

function scriptPath(): string | null {
  // `public/vendor/linux-dash` ships as `web/vendor/linux-dash`, next to the
  // backend in a built package; the project copy is the fallback while developing.
  const candidates = [
    join(HERE, '..', 'web', 'vendor', 'linux-dash', 'linux_json_api.sh'),
    join(HERE, 'web', 'vendor', 'linux-dash', 'linux_json_api.sh'),
    join(HERE, 'public', 'vendor', 'linux-dash', 'linux_json_api.sh'),
    join(HERE, '..', 'public', 'vendor', 'linux-dash', 'linux_json_api.sh'),
    join(HERE, 'vendor', 'linux-dash', 'linux_json_api.sh'),
    join(HERE, '..', 'vendor', 'linux-dash', 'linux_json_api.sh'),
    join(process.cwd(), 'public', 'vendor', 'linux-dash', 'linux_json_api.sh'),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? null
}

/** Runs one upstream bash module; null when bash or the script is missing. */
export function runBashModule(module: string, timeoutMs = 4000): Promise<string | null> {
  const script = scriptPath()
  if (!script) return Promise.resolve(null)
  return new Promise((resolve) => {
    let output = ''
    let settled = false
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    let child
    try {
      child = spawn('bash', [script, module], { stdio: ['ignore', 'pipe', 'ignore'] })
    } catch {
      resolve(null)
      return
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL')
      } catch {
        /* already gone */
      }
      finish(null)
    }, timeoutMs)

    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString()
    })
    child.on('error', () => finish(null))
    child.on('close', (code) => {
      if (code !== 0) finish(null)
      else finish(output.trim())
    })
  })
}

/** Bash first, then the empty shape the panel expects. */
async function fromBashOr<T>(module: string, fallback: T): Promise<T> {
  const text = await runBashModule(module)
  if (!text) return fallback
  try {
    return JSON.parse(text) as T
  } catch {
    return fallback
  }
}

export const scheduledCrons = (): Promise<unknown> => fromBashOr('scheduled_crons', [])
export const cronHistory = (): Promise<unknown> => fromBashOr('cron_history', [])
export const dockerProcesses = (): Promise<unknown> => fromBashOr('docker_processes', [])
export const pm2Stats = (): Promise<unknown> => fromBashOr('pm2_stats', [])
export const recentAccountLogins = (): Promise<unknown> => fromBashOr('recent_account_logins', [])
export const ping = (): Promise<unknown> => fromBashOr('ping', [])
export const redis = (): Promise<unknown> => fromBashOr('redis', {})
export const memcached = (): Promise<unknown> => fromBashOr('memcached', {})
export const internetSpeed = (): Promise<unknown> => fromBashOr('internet_speed', {})
