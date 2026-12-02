/**
 * linux-dash backend for Dopame OS.
 *
 * Replaces the upstream Express + `linux_json_api.sh` server:
 *  - serves the pages and assets from `public/` (copied to `web/` when built)
 *  - `GET /server/?module=<name>` answers with the same JSON the bash script produced
 *  - `GET /websocket` tells the page it may use a WebSocket
 *  - a WebSocket on any path: the page sends a module name, the server answers
 *    `{ "moduleName": ..., "output": "<json text>" }` and keeps pushing that module
 *    for the panels which only asked once (tables, key/value lists)
 *
 * The app runs on Bun in Dopame OS, so the socket is created with `Bun.serve()`;
 * `Bun.serve` is what the runtime patches to listen on the app's private unix
 * socket instead of TCP port 3000. Node.js needs no such patch but Bun's
 * `node:http` drops the bytes written to an upgraded socket, so there the same
 * routes run on `node:http` with hand-written WebSocket framing.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collect, moduleNames } from './src/collectors/index.ts'
import { live } from './src/collectors/live.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const PORT = 3000

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

/** `public/` in the project, `web/` in a built package. */
function resolveWebRoot(): string {
  const candidates = [
    join(HERE, 'public'), // dev, server.ts at the project root
    join(HERE, '..', 'web'), // built: .acde/backend -> .acde/web
    join(HERE, 'web'), // server.js next to web/
    join(HERE, '..', 'public'),
    join(process.cwd(), 'public'),
  ]
  for (const dir of candidates) {
    if (existsSync(join(dir, 'index.html'))) return dir
  }
  return candidates[0]
}

const WEB = resolveWebRoot()

/* ------------------------------------------------------------- requests */

interface Reply {
  status: number
  type: string
  body: string | Uint8Array
}

function text(status: number, body: string): Reply {
  return { status, type: 'text/plain; charset=utf-8', body }
}

function json(status: number, value: unknown): Reply {
  return { status, type: 'application/json; charset=utf-8', body: JSON.stringify(value) }
}

async function serveStatic(pathname: string): Promise<Reply> {
  let rel = pathname
  try {
    rel = decodeURIComponent(pathname)
  } catch {
    /* keep the raw path */
  }
  if (rel === '/' || rel === '') rel = '/index.html'

  const file = normalize(join(WEB, rel))
  if (!file.startsWith(WEB + sep)) return text(403, 'forbidden')

  try {
    const info = await stat(file)
    if (!info.isFile()) return text(404, 'not found')
    const body = await readFile(file)
    return {
      status: 200,
      type: MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      body: new Uint8Array(body),
    }
  } catch {
    return text(404, 'not found')
  }
}

/** The JSON text for a module; never throws, never returns invalid JSON. */
async function moduleJson(name: string): Promise<string> {
  try {
    const data = await collect(name)
    return JSON.stringify(data ?? null)
  } catch (error) {
    return JSON.stringify({ error: error instanceof Error ? error.message : String(error) })
  }
}

async function route(method: string, rawUrl: string, socketSupport: boolean): Promise<Reply> {
  const url = new URL(rawUrl, 'http://localhost')
  const path = url.pathname

  // `/websocket` is both the capability probe and — in the browser — the URL the
  // upgrade itself arrives on, so a plain GET here only ever answers the probe.
  if (path === '/websocket' || path === '/websocket/') {
    return json(200, { websocket_support: socketSupport })
  }

  if (path === '/server/' || path === '/server') {
    const name = (url.searchParams.get('module') ?? '').trim()
    if (!name) return json(400, { error: 'module is required', modules: moduleNames })
    return { status: 200, type: 'application/json; charset=utf-8', body: await moduleJson(name) }
  }

  if (path === '/api/ping') return json(200, { ok: true, at: new Date().toISOString() })

  if (path === '/api/modules') return json(200, moduleNames)

  // The three panels this app adds on top of upstream: alerts, ports, disk io.
  if (path === '/api/live') {
    return { status: 200, type: 'application/json; charset=utf-8', body: JSON.stringify(await live()) }
  }

  if (path.startsWith('/api/module/')) {
    const name = path.slice('/api/module/'.length)
    return { status: 200, type: 'application/json; charset=utf-8', body: await moduleJson(name) }
  }

  if (method !== 'GET' && method !== 'HEAD') return text(405, 'method not allowed')

  return serveStatic(path)
}

/* ------------------------------------------------------------- WebSocket */

/**
 * The panels which only ask once (tables, key/value lists) never re-request, so
 * every subscription is re-pushed when it has been quiet for a while. Charts ask
 * again on their own refresh rate, which just moves this deadline forward.
 */
const IDLE_PUSH_MS = 3500

class Subscription {
  readonly module: string
  lastRequest = Date.now()

  constructor(module: string) {
    this.module = module
  }
}

class Subscriptions {
  private subs = new Map<string, Subscription>()
  private timer: ReturnType<typeof setInterval> | null = null

  constructor(private readonly deliver: (text: string) => void) {}

  request(name: string): void {
    const sub = this.subs.get(name)
    if (sub) sub.lastRequest = Date.now()
    else this.subs.set(name, new Subscription(name))
    void this.push(name)
  }

  start(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.tick(), 1000)
    disklessTimer(this.timer)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.subs.clear()
  }

  private tick(): void {
    const now = Date.now()
    for (const sub of this.subs.values()) {
      if (now - sub.lastRequest > IDLE_PUSH_MS) {
        sub.lastRequest = now
        void this.push(sub.module)
      }
    }
  }

  private async push(name: string): Promise<void> {
    const output = await moduleJson(name)
    this.deliver(JSON.stringify({ moduleName: name, output }))
  }
}

function disklessTimer(timer: ReturnType<typeof setInterval>): void {
  const unref = (timer as { unref?: () => void }).unref
  if (typeof unref === 'function') unref.call(timer)
}

/* ------------------------------------------------- Bun (Dopame OS runtime) */

type BunSocket = {
  data: { subs: Subscriptions; open: boolean }
  send(text: string): void
  close(): void
}

/** `Bun.serve` — the runtime rewrites its port to the app's private socket. */
function startOnBun(bun: any): void {
  const server = bun.serve({
    port: PORT,
    fetch(req: Request, srv: any) {
      if (req.headers.get('upgrade')?.toLowerCase() === 'websocket') {
        const upgraded = srv.upgrade(req, {
          data: { open: true, subs: null as unknown as Subscriptions },
        })
        if (upgraded) return undefined
        return new Response('websocket upgrade failed', { status: 400 })
      }
      return route(req.method, new URL(req.url).pathname + new URL(req.url).search, true).then(
        (reply) => new Response(reply.body, { status: reply.status, headers: { 'Content-Type': reply.type, 'Cache-Control': 'no-store' } }),
      )
    },
    websocket: {
      open(ws: BunSocket) {
        ws.data.open = true
        ws.data.subs = new Subscriptions((t) => {
          try {
            ws.send(t)
          } catch {
            /* connection already gone */
          }
        })
        ws.data.subs.start()
      },
      message(ws: BunSocket, message: string | Buffer) {
        const name = (typeof message === 'string' ? message : message.toString('utf8')).trim()
        if (name) ws.data.subs.request(name)
      },
      close(ws: BunSocket) {
        ws.data.open = false
        ws.data.subs?.stop()
      },
    },
  })
  console.log(`[linuxdash] bun.serve on port ${PORT}, pages from ${WEB}${server ? '' : ''}`)
}

/* ------------------------------------------------------- Node.js fallback */

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

class NodeSocket {
  private socket: import('node:net').Socket
  private buffer: Buffer = Buffer.alloc(0)
  private fragments: Buffer[] = []
  private closed = false
  readonly subs: Subscriptions

  constructor(socket: import('node:net').Socket) {
    this.socket = socket
    this.subs = new Subscriptions((t) => this.sendText(t))
    socket.on('data', (chunk: Buffer) => this.onData(chunk))
    socket.on('error', () => this.close())
    socket.on('close', () => this.close())
    this.subs.start()
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const message = this.readFrame()
      if (message === null) break
      if (message.opcode === 0x1) {
        const name = message.payload.toString('utf8').trim()
        if (name) this.subs.request(name)
      } else if (message.opcode === 0x8) {
        this.close()
        return
      } else if (message.opcode === 0x9) this.write(0xa, message.payload)
    }
  }

  private readFrame(): { opcode: number; payload: Buffer } | null {
    const buf = this.buffer
    if (buf.length < 2) return null
    const fin = (buf[0] & 0x80) !== 0
    const opcode = buf[0] & 0x0f
    const masked = (buf[1] & 0x80) !== 0
    let length = buf[1] & 0x7f
    let offset = 2

    if (length === 126) {
      if (buf.length < offset + 2) return null
      length = buf.readUInt16BE(offset)
      offset += 2
    } else if (length === 127) {
      if (buf.length < offset + 8) return null
      const high = buf.readUInt32BE(offset)
      const low = buf.readUInt32BE(offset + 4)
      length = high * 2 ** 32 + low
      offset += 8
    }

    const maskOffset = offset
    if (masked) offset += 4
    if (buf.length < offset + length) return null

    let payload = buf.subarray(offset, offset + length)
    if (masked) {
      const mask = buf.subarray(maskOffset, maskOffset + 4)
      const out = Buffer.alloc(length)
      for (let i = 0; i < length; i += 1) out[i] = payload[i] ^ mask[i % 4]
      payload = out
    }

    this.buffer = buf.subarray(offset + length)

    if (!fin) {
      this.fragments.push(Buffer.from(payload))
      return { opcode: -1, payload: Buffer.alloc(0) }
    }
    if (this.fragments.length) {
      this.fragments.push(Buffer.from(payload))
      const whole = Buffer.concat(this.fragments)
      this.fragments = []
      return { opcode: opcode === 0 ? 0x1 : opcode, payload: whole }
    }
    return { opcode, payload }
  }

  sendText(text: string): void {
    this.write(0x1, Buffer.from(text, 'utf8'))
  }

  private write(opcode: number, payload: Buffer): void {
    if (this.closed || this.socket.destroyed) return
    const length = payload.length
    let header: Buffer
    if (length < 126) {
      header = Buffer.from([0x80 | opcode, length])
    } else if (length < 65536) {
      header = Buffer.alloc(4)
      header[0] = 0x80 | opcode
      header[1] = 126
      header.writeUInt16BE(length, 2)
    } else {
      header = Buffer.alloc(10)
      header[0] = 0x80 | opcode
      header[1] = 127
      header.writeUInt32BE(Math.floor(length / 2 ** 32), 2)
      header.writeUInt32BE(length >>> 0, 6)
    }
    try {
      this.socket.write(Buffer.concat([header, payload]))
    } catch {
      this.close()
    }
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.subs.stop()
    try {
      this.socket.destroy()
    } catch {
      /* already gone */
    }
  }
}

function startOnNode(): void {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    route(req.method ?? 'GET', req.url ?? '/', true)
      .then((reply) => {
        res.writeHead(reply.status, {
          'Content-Type': reply.type,
          'Content-Length': typeof reply.body === 'string' ? Buffer.byteLength(reply.body) : reply.body.length,
          'Cache-Control': 'no-store',
        })
        res.end(reply.body)
      })
      .catch((error: unknown) => {
        try {
          const body = `internal error: ${error instanceof Error ? error.message : String(error)}`
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
          res.end(body)
        } catch {
          /* response already gone */
        }
      })
  })

  server.on('upgrade', (req: IncomingMessage, socket: import('node:net').Socket) => {
    const key = req.headers['sec-websocket-key']
    if (typeof key !== 'string' || key.length === 0) {
      socket.end('HTTP/1.1 400 Bad Request\r\n\r\n')
      return
    }
    const accept = createHash('sha1').update(key + GUID).digest('base64')
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    )
    new NodeSocket(socket)
  })

  server.on('error', (error: NodeJS.ErrnoException) => {
    console.error('[linuxdash] server error', error.message)
  })

  server.listen(PORT, () => {
    console.log(`[linuxdash] node:http on port ${PORT}, pages from ${WEB}`)
  })
}

/* ------------------------------------------------------------------ start */

const runtime = (globalThis as { Bun?: { serve?: unknown } }).Bun
if (runtime && typeof runtime.serve === 'function') startOnBun(runtime)
else startOnNode()
