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
 * The socket is created with `node:http`, so the same file runs on Bun and Node.js.
 * `listen(3000)` is rewritten by the platform to the app's private socket; no TCP
 * port is opened.
 */
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { collect, moduleNames } from './src/collectors/index.ts'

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

function send(res: ServerResponse, status: number, body: string, type = 'text/plain; charset=utf-8'): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  send(res, status, JSON.stringify(value), 'application/json; charset=utf-8')
}

async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
  let rel = pathname
  try {
    rel = decodeURIComponent(pathname)
  } catch {
    /* keep the raw path */
  }
  if (rel === '/' || rel === '') rel = '/index.html'

  const file = normalize(join(WEB, rel))
  if (!file.startsWith(WEB + sep)) {
    send(res, 403, 'forbidden')
    return
  }

  try {
    const info = await stat(file)
    if (!info.isFile()) {
      send(res, 404, 'not found')
      return
    }
    const body = await readFile(file)
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    })
    res.end(body)
  } catch {
    send(res, 404, 'not found')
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

async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost')
  const path = url.pathname

  if (path === '/websocket' || path === '/websocket/') {
    sendJson(res, 200, { websocket_support: true })
    return
  }

  if (path === '/server/' || path === '/server') {
    const name = (url.searchParams.get('module') ?? '').trim()
    if (!name) {
      sendJson(res, 400, { error: 'module is required', modules: moduleNames })
      return
    }
    send(res, 200, await moduleJson(name), 'application/json; charset=utf-8')
    return
  }

  if (path === '/api/ping') {
    sendJson(res, 200, { ok: true, at: new Date().toISOString() })
    return
  }

  if (path === '/api/modules') {
    sendJson(res, 200, moduleNames)
    return
  }

  if (path.startsWith('/api/module/')) {
    const name = path.slice('/api/module/'.length)
    send(res, 200, await moduleJson(name), 'application/json; charset=utf-8')
    return
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    send(res, 405, 'method not allowed')
    return
  }

  await serveStatic(path, res)
}

/* ------------------------------------------------------------------ WebSocket */

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

interface Subscription {
  module: string
  lastRequest: number
}

class WsConnection {
  socket: import('node:net').Socket
  buffer: Buffer = Buffer.alloc(0)
  subs = new Map<string, Subscription>()
  fragments: Buffer[] = []
  closed = false
  private timer: NodeJS.Timeout

  constructor(socket: import('node:net').Socket) {
    this.socket = socket
    socket.on('data', (chunk: Buffer) => this.onData(chunk))
    socket.on('error', () => this.close())
    socket.on('close', () => this.close())
    // Panels that ask once (tables, key/value lists) get refreshed from here.
    this.timer = setInterval(() => this.tick(), 1000)
    if (typeof this.timer.unref === 'function') this.timer.unref()
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    for (;;) {
      const message = this.readFrame()
      if (message === null) break
      if (message.opcode === 0x1) this.onText(message.payload.toString('utf8'))
      else if (message.opcode === 0x8) {
        this.close()
        return
      } else if (message.opcode === 0x9) this.write(0xa, message.payload)
      else if (message.opcode === 0xa) {
        /* pong */
      }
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

  private onText(text: string): void {
    const name = text.trim()
    if (!name) return
    const sub = this.subs.get(name)
    if (sub) sub.lastRequest = Date.now()
    else this.subs.set(name, { module: name, lastRequest: Date.now() })
    void this.push(name)
  }

  private async push(name: string): Promise<void> {
    const output = await moduleJson(name)
    if (this.closed) return
    this.sendText(JSON.stringify({ moduleName: name, output }))
  }

  private tick(): void {
    if (this.closed) return
    const now = Date.now()
    for (const sub of this.subs.values()) {
      // Charts re-ask on their own refresh rate; only the one-shot panels need this.
      if (now - sub.lastRequest > 3500) {
        sub.lastRequest = now
        void this.push(sub.module)
      }
    }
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
    clearInterval(this.timer)
    try {
      this.socket.destroy()
    } catch {
      /* already gone */
    }
  }
}

function handleUpgrade(req: IncomingMessage, socket: import('node:net').Socket): void {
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
  new WsConnection(socket)
}

/* ---------------------------------------------------------------------- server */

const server = createServer((req, res) => {
  handle(req, res).catch((error: unknown) => {
    try {
      send(res, 500, `internal error: ${error instanceof Error ? error.message : String(error)}`)
    } catch {
      /* response already gone */
    }
  })
})

server.on('upgrade', (req, socket) => handleUpgrade(req, socket as import('node:net').Socket))

server.on('error', (error: NodeJS.ErrnoException) => {
  console.error('[linuxdash] server error', error.message)
})

server.listen(PORT, () => {
  console.log(`[linuxdash] listening on ${PORT}, pages from ${WEB}`)
})
