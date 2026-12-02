import { messageStyles } from '../../domain/message.ts'
import type { LoginFlow, PublishingPlatform } from '../../application/ports.ts'
import type { DeliveryResult } from '../../domain/publishing.ts'

const groups = [
  { id: 'demo:1', title: 'Jakarta Creators' },
  { id: 'demo:2', title: 'Studio Announcements' },
  { id: 'demo:3', title: 'Community Organizers' },
  { id: 'demo:4', title: 'Saturday Workshop' },
  { id: 'demo:5', title: 'Design Circle' },
]

export class DemoPlatform implements PublishingPlatform {
  readonly id = 'demo'
  readonly formatting = messageStyles

  connect(): LoginFlow {
    return {
      result: Promise.resolve({ id: 'demo:account', platform: this.id, label: 'Demo account', credential: '' }),
      cancel() { return },
      submitPassword: () => false,
    }
  }

  async destinations() {
    return groups
  }

  async publish(): Promise<DeliveryResult> {
    return { kind: 'sent' }
  }

  async close() { return }
}
