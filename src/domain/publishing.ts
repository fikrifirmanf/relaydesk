import type { Message } from './message.ts'

export type Destination = { id: string; title: string }
export type Account = { id: string; platform: string; label: string }
export type SavedList = { id: string; name: string; destinationIds: string[] }
export type DeliveryStatus = 'queued' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'cancelled'
export type Delivery = Destination & { status: DeliveryStatus; detail: string | null }
export type Broadcast = {
  id: string
  message: Message
  createdAt: number
  scheduledAt: number | null
  canCancel: boolean
  deliveries: Delivery[]
}
export type DeliveryResult =
  | { kind: 'sent' }
  | { kind: 'failed' | 'uncertain'; detail: string }
  | { kind: 'wait'; seconds: number; detail: string }

export function selectDestinations(groups: readonly Destination[], ids: readonly string[]) {
  const wanted = new Set(ids)
  const selected = groups.filter(group => wanted.has(group.id))
  return selected.length > 0 && selected.length === wanted.size ? selected : null
}
