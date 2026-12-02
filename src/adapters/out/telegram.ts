import { createHash } from 'node:crypto'
import bigInt from 'big-integer'
import QRCode from 'qrcode'
import { Api, TelegramClient } from 'telegram'
import { StringSession } from 'telegram/sessions/index.js'
import { FloodWaitError, RPCError } from 'telegram/errors/index.js'
import type { ConnectedAccount, LoginFlow, LoginUpdate, PublishingPlatform } from '../../application/ports.ts'
import { messageStyles, type Message } from '../../domain/message.ts'
import type { DeliveryResult, Destination } from '../../domain/publishing.ts'

function blocked(rights: Api.TypeChatBannedRights | undefined) {
  if (!rights) return false
  const active = rights.untilDate === 0 || rights.untilDate < 30 || rights.untilDate * 1000 > Date.now()
  return active && (rights.viewMessages || rights.sendMessages || rights.sendPlain)
}

function groupId(entity: Api.Chat | Api.Channel) {
  return entity instanceof Api.Chat ? `group:${entity.id}` : `supergroup:${entity.id}`
}

function writableGroup(entity: unknown): entity is Api.Chat | Api.Channel {
  if (entity instanceof Api.Chat) {
    return !entity.left && !entity.deactivated && !entity.migratedTo &&
      (Boolean(entity.creator || entity.adminRights) || !blocked(entity.defaultBannedRights))
  }
  if (entity instanceof Api.Channel) {
    return Boolean(entity.megagroup && !entity.broadcast && !entity.left && !blocked(entity.bannedRights) &&
      (entity.creator || entity.adminRights || !blocked(entity.defaultBannedRights)))
  }
  return false
}

async function deadline<T>(operation: Promise<T>, milliseconds: number, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(milliseconds)
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
  let abort: () => void = () => undefined
  const cancellation = new Promise<never>((_, reject) => {
    abort = () => reject(new Error('Telegram operation interrupted.'))
    if (stop.aborted) abort()
    else stop.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([operation, cancellation])
  } finally {
    stop.removeEventListener('abort', abort)
  }
}

export class TelegramPlatform implements PublishingPlatform {
  readonly id = 'telegram'
  readonly formatting = messageStyles
  private active: { accountId: string; client: TelegramClient } | undefined
  private readonly peers = new Map<string, Api.TypeInputPeer>()

  constructor(private readonly apiId: number, private readonly apiHash: string) {}

  connect(update: LoginUpdate): LoginFlow {
    const abort = new AbortController()
    const session = new StringSession('')
    const client = this.client(session)
    let pending: ((password: string) => void) | undefined
    let rejectPassword: ((error: Error) => void) | undefined
    const signIn = async (): Promise<ConnectedAccount> => {
      await client.connect()
      abort.signal.throwIfAborted()
      const user = await client.signInUserWithQrCode({ apiId: this.apiId, apiHash: this.apiHash }, {
        qrCode: async ({ token }) => {
          if (abort.signal.aborted) throw new Error('Signed out of QR flow.')
          const url = await QRCode.toDataURL(`tg://login?token=${token.toString('base64url')}`, {
            margin: 2, width: 244,
          })
          if (!abort.signal.aborted) update({ kind: 'qr', url })
        },
        password: () => new Promise<string>((resolve, reject) => {
          if (abort.signal.aborted) {
            reject(new Error('Signed out of QR flow.'))
            return
          }
          pending = resolve
          rejectPassword = reject
          update({ kind: 'password' })
        }),
        onError: async () => abort.signal.aborted,
      })
      if (!(user instanceof Api.User)) throw new Error('Telegram did not return a user.')
      return {
        id: `telegram:${user.id}`, platform: this.id,
        label: [user.firstName, user.lastName].filter(Boolean).join(' ') || user.username || 'Telegram account',
        credential: session.save(),
      }
    }
    const result = deadline(signIn(), 180_000, abort.signal).then(account => {
      this.active = { accountId: account.id, client }
      return account
    }).catch(async error => {
      abort.abort()
      rejectPassword?.(new Error('Sign-in ended.'))
      await deadline(client.destroy(), 3000).catch(() => console.warn('Telegram sign-in connection did not close promptly.'))
      throw error
    })
    return {
      result,
      cancel: () => abort.abort(),
      submitPassword: value => {
        if (!pending) return false
        const submit = pending
        pending = undefined
        rejectPassword = undefined
        submit(value)
        return true
      },
    }
  }

  async destinations(account: ConnectedAccount): Promise<Destination[]> {
    try {
      return await deadline(this.fetchGroups(account), 45_000)
    } catch (error) {
      await this.close()
      throw error
    }
  }

  async publish(account: ConnectedAccount, destination: Destination, message: Message, deliveryId: string): Promise<DeliveryResult> {
    const abort = new AbortController()
    let invoked = false
    const send = async () => {
      const client = await this.connectedClient(account)
      if (!this.peers.has(destination.id)) await this.fetchGroups(account)
      const peer = this.peers.get(destination.id)
      if (!peer) return { kind: 'failed', detail: 'Your account can no longer send text to this group.' } as const
      const randomId = bigInt(createHash('sha256').update(deliveryId).digest().readBigInt64BE().toString())
      abort.signal.throwIfAborted()
      const entities = message.marks.map(mark => {
        const range = { offset: mark.offset, length: mark.length }
        switch (mark.kind) {
          case 'bold': return new Api.MessageEntityBold(range)
          case 'italic': return new Api.MessageEntityItalic(range)
          case 'strike': return new Api.MessageEntityStrike(range)
          case 'code': return new Api.MessageEntityCode(range)
          case 'link': return new Api.MessageEntityTextUrl({ ...range, url: mark.url })
        }
      })
      invoked = true
      await client.invoke(new Api.messages.SendMessage({
        peer, message: message.text, entities, randomId, noWebpage: true,
      }))
      return { kind: 'sent' } as const
    }
    try {
      return await deadline(send(), 55_000)
    } catch (error) {
      abort.abort()
      if (error instanceof FloodWaitError || (error instanceof RPCError && /SLOWMODE_WAIT/.test(error.errorMessage))) {
        const seconds = error instanceof FloodWaitError ? error.seconds : Number(error.errorMessage.match(/\d+$/)?.[0]) || 60
        return { kind: 'wait', seconds, detail: 'Telegram asked Relaydesk to wait before sending.' }
      }
      if (error instanceof RPCError && error.errorMessage === 'RANDOM_ID_DUPLICATE') {
        return { kind: 'uncertain', detail: 'Telegram has already seen this delivery ID.' }
      }
      if (error instanceof RPCError && error.code !== undefined && error.code >= 400 && error.code < 500) {
        return { kind: 'failed', detail: 'Telegram rejected the message. Check your account and group permissions.' }
      }
      await this.close()
      return invoked
        ? { kind: 'uncertain', detail: 'Telegram did not confirm delivery. Check the group before sending again.' }
        : { kind: 'failed', detail: 'Could not reach Telegram before sending.' }
    }
  }

  async close() {
    const client = this.active?.client
    this.active = undefined
    this.peers.clear()
    if (client) {
      await deadline(client.destroy(), 3000).catch(() => console.warn('Telegram connection did not close promptly.'))
    }
  }

  private client(session: StringSession) {
    return new TelegramClient(session, this.apiId, this.apiHash, {
      deviceModel: 'Relaydesk', connectionRetries: 1, requestRetries: 2, reconnectRetries: 1,
      autoReconnect: false, floodSleepThreshold: 0,
    })
  }

  private async connectedClient(account: ConnectedAccount) {
    if (this.active?.accountId !== account.id) {
      this.active = { accountId: account.id, client: this.client(new StringSession(account.credential)) }
    }
    const client = this.active.client
    if (!client.connected) await client.connect()
    return client
  }

  private async fetchGroups(account: ConnectedAccount) {
    const client = await this.connectedClient(account)
    const groups: Destination[] = []
    const peers = new Map<string, Api.TypeInputPeer>()
    for await (const dialog of client.iterDialogs({})) {
      if (!writableGroup(dialog.entity)) continue
      const id = groupId(dialog.entity)
      peers.set(id, dialog.inputEntity)
      groups.push({ id, title: dialog.entity.title })
    }
    if (this.active?.client !== client) throw new Error('Telegram connection changed.')
    this.peers.clear()
    for (const [id, peer] of peers) this.peers.set(id, peer)
    return groups.sort((first, second) => first.title.localeCompare(second.title))
  }
}
