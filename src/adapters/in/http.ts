import { readFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { z } from 'zod'
import { DRAFT_LIMIT } from '../../domain/message.ts'
import { formatDraft } from './composer/markdown.ts'
import { Relay, RelayError } from '../../application/relay.ts'

const destinations = z.array(z.string().min(1).max(200)).min(1).max(10_000)
const uuid = z.uuid()
const listFields = { name: z.string().trim().min(1).max(80), ids: destinations }
const requests = {
  password: z.strictObject({ password: z.string().min(1).max(1024) }),
  list: z.strictObject(listFields),
  editList: z.strictObject({ ...listFields, id: uuid }),
  deleteList: z.strictObject({ id: uuid }),
  cancelBroadcast: z.strictObject({ id: uuid }),
  send: z.strictObject({
    id: uuid, text: z.string().max(DRAFT_LIMIT), format: z.enum(['plain', 'markdown']).default('plain'),
    ids: destinations, scheduledAt: z.int().positive().max(8_640_000_000_000_000).optional(),
  }),
}

async function body<T>(request: IncomingMessage, schema: z.ZodType<T>): Promise<T> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk)
    size += buffer.length
    if (size > 1024 * 1024) throw new RelayError(413, 'This request is too large.')
    chunks.push(buffer)
  }
  let value: unknown
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RelayError(400, 'This request does not contain valid JSON.')
  }
  const parsed = schema.safeParse(value)
  if (!parsed.success) throw new RelayError(400, 'Check the fields and try again.')
  return parsed.data
}

function json(response: ServerResponse, status: number, data: object) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

export function dashboardServer(relay: Relay, port: number, root: string) {
  const hostname = `127.0.0.1:${port}`
  const origin = `http://${hostname}`
  return createServer({ requestTimeout: 15_000 }, async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    response.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'")
    if (request.headers.host !== hostname || (request.headers.origin && request.headers.origin !== origin)) {
      json(response, 403, { error: 'Open Relaydesk using the local address printed in the terminal.' })
      return
    }
    const path = request.url?.split('?')[0]
    try {
      if (request.method === 'GET' && path === '/api/state') {
        json(response, 200, relay.state())
        return
      }
      if (request.method === 'POST') {
        if (request.headers.origin !== origin || request.headers['content-type']?.split(';')[0] !== 'application/json') {
          throw new RelayError(403, 'Open Relaydesk before changing dashboard data.')
        }
        switch (path) {
          case '/api/connect': relay.beginLogin(); break
          case '/api/cancel-connect': relay.cancelLogin(); break
          case '/api/password': relay.password((await body(request, requests.password)).password); break
          case '/api/refresh': relay.refresh(); break
          case '/api/lists': {
            const { name, ids } = await body(request, requests.list)
            relay.saveList(name, ids)
            break
          }
          case '/api/edit-list': {
            const { id, name, ids } = await body(request, requests.editList)
            relay.editList(id, name, ids)
            break
          }
          case '/api/delete-list': relay.deleteList((await body(request, requests.deleteList)).id); break
          case '/api/cancel-broadcast': relay.cancelScheduled((await body(request, requests.cancelBroadcast)).id); break
          case '/api/send': {
            const { id, text, format, ids, scheduledAt } = await body(request, requests.send)
            relay.enqueue(id, formatDraft(text, format, relay.formatting), ids, scheduledAt)
            break
          }
          default: throw new RelayError(404, 'Page not found.')
        }
        json(response, 200, { ok: true })
        return
      }
      const asset = path && /^\/assets\/[\w.-]+\.(js|css)$/.test(path)
      if (request.method === 'GET' && (path === '/' || asset)) {
        const file = path === '/' ? 'index.html' : String(path).slice(1)
        const content = await readFile(resolve(root, file))
        const mime = file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html'
        response.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8` })
        response.end(content)
        return
      }
      throw new RelayError(404, 'Page not found.')
    } catch (error) {
      if (error instanceof RelayError) {
        json(response, error.status, { error: error.message })
        return
      }
      console.error('Dashboard request failed', { method: request.method, path, type: error instanceof Error ? error.name : 'Unknown' })
      json(response, 500, { error: 'Relaydesk could not complete the request. Try again.' })
    }
  })
}
