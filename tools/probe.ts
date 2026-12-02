/**
 * Prints every module's answer, so the collectors can be checked against a real
 * Linux machine (`free -m`, `df -h`, `top`) without starting the desktop:
 *
 *   bun tools/probe.ts                 # all modules
 *   bun tools/probe.ts memory_info cpu_info
 */
import { collect, moduleNames } from '../src/collectors/index.ts'

const wanted = process.argv.slice(2)
const names = wanted.length > 0 ? wanted : moduleNames

for (const name of names) {
  const started = Date.now()
  const value = await collect(name)
  const ms = Date.now() - started
  const text = JSON.stringify(value)
  const clipped = text.length > 1200 ? `${text.slice(0, 1200)}…` : text
  console.log(`--- ${name} (${ms} ms)\n${clipped}`)
}
