import 'server-only'

import net from 'node:net'
import tls from 'node:tls'

type RespValue = string | number | null | RespValue[]

interface ParsedEndpoint {
  host: string
  port: number
  username?: string
  password?: string
  db: number
  useTls: boolean
}

export function parseRedisUrl(raw: string): ParsedEndpoint | null {
  try {
    const url = new URL(raw)
    if (url.protocol !== 'redis:' && url.protocol !== 'rediss:') return null
    const host = url.hostname
    if (!host) return null
    const port = url.port ? Number(url.port) : 6379
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null
    const dbPart = url.pathname.replace(/^\/+/, '')
    const db = dbPart ? Number(dbPart) : 0
    if (!Number.isInteger(db) || db < 0) return null
    return {
      host,
      port,
      username: url.username ? decodeURIComponent(url.username) : undefined,
      password: url.password ? decodeURIComponent(url.password) : undefined,
      db,
      useTls: url.protocol === 'rediss:',
    }
  } catch {
    return null
  }
}

export function encodeRespCommand(args: readonly (string | number)[]): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`, 'utf8')]
  for (const arg of args) {
    const buf = Buffer.from(String(arg), 'utf8')
    parts.push(Buffer.from(`$${buf.length}\r\n`, 'utf8'), buf, Buffer.from('\r\n', 'utf8'))
  }
  return Buffer.concat(parts)
}

export class RespDecoder {
  private buffer: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): RespValue[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk])
    const results: RespValue[] = []
    while (true) {
      const parsed = this.tryRead(0)
      if (!parsed) break
      results.push(parsed.value)
      this.buffer = this.buffer.subarray(parsed.nextOffset)
    }
    return results
  }

  private readLine(offset: number): { line: string; nextOffset: number } | null {
    const crlf = this.buffer.indexOf('\r\n', offset)
    if (crlf === -1) return null
    return {
      line: this.buffer.toString('utf8', offset, crlf),
      nextOffset: crlf + 2,
    }
  }

  private tryRead(offset: number): { value: RespValue; nextOffset: number } | null {
    if (offset >= this.buffer.length) return null
    const prefix = String.fromCharCode(this.buffer[offset]!)
    const header = this.readLine(offset + 1)
    if (!header) return null

    if (prefix === '+') return { value: header.line, nextOffset: header.nextOffset }
    if (prefix === '-') throw new Error(`Redis error: ${header.line}`)
    if (prefix === ':') return { value: Number(header.line), nextOffset: header.nextOffset }
    if (prefix === '$') {
      const len = Number(header.line)
      if (len === -1) return { value: null, nextOffset: header.nextOffset }
      const end = header.nextOffset + len
      if (this.buffer.length < end + 2) return null
      return {
        value: this.buffer.toString('utf8', header.nextOffset, end),
        nextOffset: end + 2,
      }
    }
    if (prefix === '*') {
      const count = Number(header.line)
      if (count === -1) return { value: null, nextOffset: header.nextOffset }
      const items: RespValue[] = []
      let cursor = header.nextOffset
      for (let i = 0; i < count; i++) {
        const item = this.tryRead(cursor)
        if (!item) return null
        items.push(item.value)
        cursor = item.nextOffset
      }
      return { value: items, nextOffset: cursor }
    }
    throw new Error(`Unsupported RESP prefix: ${prefix}`)
  }
}

/**
 * Execute one or more RESP commands over a short-lived socket with a strict
 * timeout so an unreachable Redis never blocks a request.
 */
export async function runRedisCommands(
  redisUrl: string,
  commands: readonly (readonly (string | number)[])[],
  timeoutMs = 500,
): Promise<RespValue[]> {
  const endpoint = parseRedisUrl(redisUrl)
  if (!endpoint) throw new Error('Invalid REDIS_URL')

  const preamble: (readonly (string | number)[])[] = []
  if (endpoint.password) {
    preamble.push(
      endpoint.username
        ? ['AUTH', endpoint.username, endpoint.password]
        : ['AUTH', endpoint.password],
    )
  }
  if (endpoint.db > 0) {
    preamble.push(['SELECT', endpoint.db])
  }

  const all = [...preamble, ...commands]
  const payload = Buffer.concat(all.map(encodeRespCommand))

  return new Promise<RespValue[]>((resolve, reject) => {
    const socket = endpoint.useTls
      ? tls.connect({ host: endpoint.host, port: endpoint.port, servername: endpoint.host })
      : net.createConnection({ host: endpoint.host, port: endpoint.port })

    const decoder = new RespDecoder()
    const replies: RespValue[] = []
    let settled = false

    const finish = (err: Error | null) => {
      if (settled) return
      settled = true
      socket.destroy()
      if (err) reject(err)
      else resolve(replies.slice(preamble.length))
    }

    socket.setTimeout(timeoutMs)
    socket.on('timeout', () => finish(new Error('Redis command timed out')))
    socket.on('error', (err) => finish(err))
    socket.on('connect', () => {
      socket.write(payload)
    })
    socket.on('data', (chunk: Buffer) => {
      try {
        replies.push(...decoder.push(chunk))
        if (replies.length >= all.length) {
          finish(null)
        }
      } catch (err) {
        finish(err instanceof Error ? err : new Error(String(err)))
      }
    })
    socket.on('end', () => {
      if (replies.length >= all.length) finish(null)
      else finish(new Error('Redis connection closed early'))
    })
  })
}
