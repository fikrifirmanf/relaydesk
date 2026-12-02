import type { Message, MessageStyle } from '../domain/message.ts'
import type { Account, Broadcast, DeliveryResult, Destination, SavedList } from '../domain/publishing.ts'

export type ConnectedAccount = Account & { credential: string }
export type LoginUpdate = (step: { kind: 'qr'; url: string } | { kind: 'password' }) => void
export type LoginFlow = {
  result: Promise<ConnectedAccount>
  submitPassword(value: string): boolean
  cancel(): void
}
export interface PublishingPlatform {
  readonly id: string
  readonly formatting: readonly MessageStyle[]
  connect(update: LoginUpdate): LoginFlow
  destinations(account: ConnectedAccount): Promise<Destination[]>
  publish(account: ConnectedAccount, destination: Destination, message: Message, deliveryId: string): Promise<DeliveryResult>
  close(): Promise<void>
}

export type Work = {
  id: string
  account: ConnectedAccount
  destination: Destination
  message: Message
  attempts: number
}
export interface PublishingStore {
  account(): ConnectedAccount | null
  connect(account: ConnectedAccount): void
  groups(accountId: string): Destination[]
  replaceGroups(accountId: string, groups: Destination[]): void
  lists(accountId: string): SavedList[]
  list(accountId: string, id: string): SavedList | null
  updateList(accountId: string, list: SavedList): boolean
  saveList(accountId: string, list: SavedList): void
  deleteList(accountId: string, id: string): void
  enqueue(accountId: string, id: string, message: Message, groups: Destination[], now: number, scheduledAt?: number): 'accepted' | 'conflict' | 'past'
  cancelScheduled(accountId: string, id: string): 'cancelled' | 'started' | 'missing'
  history(accountId: string): Broadcast[]
  claim(now: number): Work | null
  finish(work: Work, result: DeliveryResult, now: number): void
  recover(): void
}
