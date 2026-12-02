import { MESSAGE_LIMIT, type Message } from '../domain/message.ts'
import { selectDestinations } from '../domain/publishing.ts'
import type { LoginFlow, PublishingPlatform, PublishingStore } from './ports.ts'

export class RelayError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

type LoginState = { kind: 'idle' | 'connecting' | 'password' }
  | { kind: 'qr'; url: string }
  | { kind: 'error'; message: string }

export class Relay {
  private login: LoginFlow | undefined
  private loginState: LoginState = { kind: 'idle' }
  private refreshState: { kind: 'idle' | 'loading' } | { kind: 'error'; message: string } = { kind: 'idle' }
  private working = false

  constructor(
    private readonly store: PublishingStore,
    private readonly platform: PublishingPlatform,
    private readonly newId: () => string,
    private readonly now: () => number,
  ) {}

  get formatting() {
    return this.platform.formatting
  }

  state() {
    const account = this.store.account()
    return {
      platform: this.platform.id,
      formatting: this.formatting,
      account: account && { id: account.id, platform: account.platform, label: account.label },
      groups: account ? this.store.groups(account.id) : [],
      lists: account ? this.store.lists(account.id) : [],
      history: account ? this.store.history(account.id) : [],
      login: this.loginState,
      refresh: this.refreshState,
    }
  }

  beginLogin() {
    if (this.store.account()) throw new RelayError(409, 'An account is already connected.')
    if (this.login) return
    this.loginState = { kind: 'connecting' }
    let flow: LoginFlow
    try {
      flow = this.platform.connect(step => { this.loginState = step })
    } catch {
      this.loginState = { kind: 'error', message: 'Could not start Telegram sign-in. Try again.' }
      return
    }
    this.login = flow
    void flow.result.then(account => {
      if (this.login !== flow) return
      this.store.connect(account)
      this.login = undefined
      this.loginState = { kind: 'idle' }
      this.refresh()
    }).catch(() => {
      if (this.login !== flow) return
      this.login = undefined
      this.loginState = { kind: 'error', message: 'Sign-in ended. Start again to get a new code.' }
    })
  }

  password(value: string) {
    if (!this.login?.submitPassword(value)) throw new RelayError(409, 'Telegram is not waiting for a password.')
    this.loginState = { kind: 'connecting' }
  }

  cancelLogin() {
    const flow = this.login
    this.login = undefined
    this.loginState = { kind: 'idle' }
    flow?.cancel()
  }

  refresh() {
    const account = this.requireAccount()
    if (this.refreshState.kind === 'loading') return
    this.refreshState = { kind: 'loading' }
    void this.platform.destinations(account).then(groups => {
      this.store.replaceGroups(account.id, groups)
      this.refreshState = { kind: 'idle' }
    }).catch(() => {
      this.refreshState = { kind: 'error', message: 'Could not refresh groups. Try refreshing again.' }
    })
  }

  saveList(name: string, ids: string[]) {
    const account = this.requireAccount()
    const groups = this.selected(account.id, ids)
    this.store.saveList(account.id, { id: this.newId(), name, destinationIds: groups.map(group => group.id) })
  }

  editList(id: string, name: string, ids: string[]) {
    const account = this.requireAccount()
    const current = this.store.list(account.id, id)
    if (!current) throw new RelayError(404, 'That saved list is no longer available.')
    const allowed = new Set([...current.destinationIds, ...this.store.groups(account.id).map(group => group.id)])
    const destinationIds = [...new Set(ids)]
    if (!destinationIds.length || destinationIds.some(groupId => !allowed.has(groupId))) {
      throw new RelayError(409, 'Some groups are unavailable. Review your selection again.')
    }
    if (!this.store.updateList(account.id, { id, name, destinationIds })) {
      throw new RelayError(404, 'That saved list is no longer available.')
    }
  }

  deleteList(id: string) {
    this.store.deleteList(this.requireAccount().id, id)
  }

  enqueue(id: string, message: Message, ids: string[], scheduledAt?: number) {
    if (!message.text.trim() || message.text.length > MESSAGE_LIMIT) {
      throw new RelayError(400, 'Enter a message of up to 4,096 characters.')
    }
    const account = this.requireAccount()
    const groups = this.selected(account.id, ids)
    const result = this.store.enqueue(account.id, id, message, groups, this.now(), scheduledAt)
    if (result === 'past') throw new RelayError(400, 'Choose a time in the future.')
    if (result === 'conflict') {
      throw new RelayError(409, 'That confirmation was already used for a different broadcast.')
    }
  }

  cancelScheduled(id: string) {
    const account = this.requireAccount()
    const result = this.store.cancelScheduled(account.id, id)
    if (result === 'missing') throw new RelayError(404, 'That scheduled broadcast is no longer available.')
    if (result === 'started') throw new RelayError(409, 'Delivery has already started. This broadcast can no longer be cancelled.')
  }

  recover() {
    this.store.recover()
  }

  async deliverOne() {
    if (this.working) return
    this.working = true
    try {
      const work = this.store.claim(this.now())
      if (!work) return
      const result = await this.platform.publish(work.account, work.destination, work.message, work.id).catch(() => ({
        kind: 'uncertain' as const,
        detail: 'The platform did not confirm delivery.',
      }))
      this.store.finish(work, result, this.now())
    } finally {
      this.working = false
    }
  }

  private requireAccount() {
    const account = this.store.account()
    if (!account || account.platform !== this.platform.id) throw new RelayError(409, 'Connect an account first.')
    return account
  }

  private selected(accountId: string, ids: string[]) {
    const groups = selectDestinations(this.store.groups(accountId), ids)
    if (!groups) throw new RelayError(409, 'Some groups are unavailable. Review your selection again.')
    return groups
  }
}
