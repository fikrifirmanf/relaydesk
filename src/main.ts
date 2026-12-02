import { randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { z } from 'zod'
import { Relay } from './application/relay.ts'
import { SqliteStore } from './adapters/out/sqlite.ts'
import { DemoPlatform } from './adapters/out/demo.ts'
import { TelegramPlatform } from './adapters/out/telegram.ts'
import { dashboardServer } from './adapters/in/http.ts'

const config = z.object({
  PORT: z.coerce.number().int().min(1024).max(65535).default(4317),
  RELAYDESK_MODE: z.enum(['demo', 'telegram']).default('demo'),
  RELAYDESK_DATA_DIR: z.string().min(1).default('.relaydesk'),
  TELEGRAM_API_ID: z.coerce.number().int().positive().optional(),
  TELEGRAM_API_HASH: z.string().regex(/^[a-fA-F0-9]{32}$/).optional(),
}).safeParse(process.env)
if (!config.success) throw new Error('Check Relaydesk environment settings in README.md.')
const settings = config.data
if (settings.RELAYDESK_MODE === 'telegram' && (!settings.TELEGRAM_API_ID || !settings.TELEGRAM_API_HASH)) {
  throw new Error('Set TELEGRAM_API_ID and TELEGRAM_API_HASH to use Telegram mode.')
}
const platform = settings.RELAYDESK_MODE === 'telegram' && settings.TELEGRAM_API_ID && settings.TELEGRAM_API_HASH
  ? new TelegramPlatform(settings.TELEGRAM_API_ID, settings.TELEGRAM_API_HASH)
  : new DemoPlatform()
const folder = resolve(settings.RELAYDESK_DATA_DIR, platform.id)
await mkdir(folder, { recursive: true, mode: 0o700 })
const keyPath = resolve(folder, 'session.key')
try {
  await writeFile(keyPath, randomBytes(32), { mode: 0o600, flag: 'wx' })
} catch (error) {
  if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
}
const key = await readFile(keyPath)
const store = new SqliteStore(resolve(folder, 'relaydesk.sqlite'), key)
const relay = new Relay(store, platform, randomUUID, Date.now)
const server = dashboardServer(relay, settings.PORT, resolve('dist'))

let timer: ReturnType<typeof setInterval> | undefined
server.listen(settings.PORT, '127.0.0.1', () => {
  relay.recover()
  timer = setInterval(() => {
    void relay.deliverOne().catch(error => {
      console.error('Delivery worker failed', { type: error instanceof Error ? error.name : 'Unknown' })
    })
  }, 500)
  console.log(`Relaydesk (${platform.id}) is open at http://127.0.0.1:${settings.PORT}`)
})

const stop = () => {
  clearInterval(timer)
  relay.cancelLogin()
  server.close()
  void platform.close().finally(() => process.exit(0))
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
