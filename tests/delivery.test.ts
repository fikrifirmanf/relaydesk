import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { Relay } from '../src/application/relay.ts'
import { DemoPlatform } from '../src/adapters/out/demo.ts'
import { SqliteStore } from '../src/adapters/out/sqlite.ts'
import type { DeliveryResult } from '../src/domain/publishing.ts'

const account = { id: 'demo:owner', platform: 'demo', label: 'Test owner', credential: 'sample-session' }
const groups = [{ id: 'demo:a', title: 'Organizers' }, { id: 'demo:b', title: 'Volunteers' }]
const timestamp = 1_000_000
const plain = (text: string) => ({ text, marks: [] })

function setup() {
  const store = new SqliteStore(':memory:', Buffer.alloc(32, 42))
  store.connect(account)
  store.replaceGroups(account.id, groups)
  return store
}

test('saves the confirmed recipients and accepts the same confirmation only once', async t => {
  const store = setup()
  t.after(() => store.close())
  const relay = new Relay(store, new DemoPlatform(), () => 'list-1', () => timestamp)
  const state = relay.state()
  assert.deepEqual(state.account, { id: account.id, platform: 'demo', label: 'Test owner' })
  assert.throws(() => relay.enqueue('send-1', plain('Update'), ['demo:missing']), /unavailable/)
  relay.saveList('Event crew', groups.map(group => group.id))
  assert.deepEqual(relay.state().lists, [{ id: 'list-1', name: 'Event crew', destinationIds: ['demo:a', 'demo:b'] }])

  relay.enqueue('send-1', plain('Update'), ['demo:a'])
  relay.enqueue('send-1', plain('Update'), ['demo:a'])
  assert.throws(() => relay.enqueue('send-1', plain('Different update'), ['demo:b']), /already used/)
  await relay.deliverOne()
  assert.deepEqual(relay.state().history, [{
    id: 'send-1', message: plain('Update'), createdAt: timestamp, scheduledAt: null, canCancel: false,
    deliveries: [{ ...groups[0], status: 'sent', detail: null }],
  }])
})

test('delays the account after a flood wait and preserves individual delivery results', async t => {
  class LimitedPlatform extends DemoPlatform {
    calls: string[] = []
    override async publish(_account?: unknown, destination?: { id: string }): Promise<DeliveryResult> {
      this.calls.push(destination?.id ?? '')
      return this.calls.length === 1
        ? { kind: 'wait', seconds: 10, detail: 'Wait before retrying.' }
        : destination?.id === 'demo:a'
          ? { kind: 'sent' }
          : { kind: 'failed', detail: 'No posting permission.' }
    }
  }
  const store = setup()
  t.after(() => store.close())
  const platform = new LimitedPlatform()
  let now = timestamp
  const relay = new Relay(store, platform, () => 'unused', () => now)
  relay.enqueue('send-2', plain('Schedule change'), ['demo:a', 'demo:b'])
  await relay.deliverOne()
  now += 9_999
  await relay.deliverOne()
  assert.deepEqual(platform.calls, ['demo:a'])
  now += 1
  await relay.deliverOne()
  now += 1_100
  await relay.deliverOne()
  assert.deepEqual(relay.state().history[0].deliveries, [
    { ...groups[0], status: 'sent', detail: null },
    { ...groups[1], status: 'failed', detail: 'No posting permission.' },
  ])
})

test('recovers an interrupted send as uncertain without resending it', t => {
  const store = setup()
  t.after(() => store.close())
  store.enqueue(account.id, 'send-3', plain('Reminder'), groups, timestamp)
  assert.equal(store.claim(timestamp)?.destination.id, 'demo:a')
  store.recover()
  assert.equal(store.claim(timestamp)?.destination.id, 'demo:b')
  assert.deepEqual(store.history(account.id)[0].deliveries.map(delivery => delivery.status), ['uncertain', 'sending'])
})

test('snapshots formatting for delivery and rejects formatting changes under the same confirmation', async t => {
  const store = setup()
  t.after(() => store.close())
  const relay = new Relay(store, new DemoPlatform(), () => 'unused', () => timestamp)
  const title = 'Crew update'
  const message = { text: title, marks: [{ kind: 'bold' as const, offset: 0, length: 4 }] }
  relay.enqueue('send-4', message, ['demo:b'])
  assert.throws(() => relay.enqueue('send-4', plain(title), ['demo:b']), /already used/)
  const work = store.claim(timestamp)
  assert.deepEqual(work?.message, message)
  assert.deepEqual(relay.state().history[0].message, message)
})

test('opens an existing database without interpreting old text as Markdown', t => {
  const directory = mkdtempSync(join(tmpdir(), 'relaydesk-legacy-'))
  const path = join(directory, 'relaydesk.sqlite')
  const previous = new DatabaseSync(path)
  previous.exec(`
    CREATE TABLE broadcasts (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, text TEXT NOT NULL,
      created INTEGER NOT NULL, groups_json TEXT NOT NULL
    )
  `)
  previous.prepare('INSERT INTO broadcasts(id, account_id, text, created, groups_json) VALUES (?, ?, ?, ?, ?)').run(
    'old-send', account.id, '**type this literally**', timestamp, '[]',
  )
  previous.close()

  const store = new SqliteStore(path, Buffer.alloc(32, 42))
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  assert.deepEqual(store.history(account.id)[0].message, plain('**type this literally**'))
})

test('edits a saved list without changing a broadcast already queued from it', t => {
  const store = setup()
  t.after(() => store.close())
  const relay = new Relay(store, new DemoPlatform(), () => 'edit-list', () => timestamp)
  relay.saveList('Original crew', ['demo:a'])
  relay.enqueue('before-edit', plain('Schedule'), ['demo:a'])

  store.replaceGroups(account.id, [groups[1]])
  assert.throws(() => relay.editList('edit-list', 'Invalid crew', ['demo:unknown']), /unavailable/)
  relay.editList('edit-list', 'Full crew', ['demo:a', 'demo:b'])
  assert.deepEqual(relay.state().lists, [
    { id: 'edit-list', name: 'Full crew', destinationIds: ['demo:a', 'demo:b'] },
  ])
  relay.editList('edit-list', 'New crew', ['demo:b'])
  assert.deepEqual(relay.state().lists, [
    { id: 'edit-list', name: 'New crew', destinationIds: ['demo:b'] },
  ])
  assert.deepEqual(relay.state().history[0].deliveries.map(delivery => delivery.id), ['demo:a'])
  assert.throws(() => relay.editList('missing-list', 'Missing', ['demo:b']), /no longer available/)
})

test('keeps a broadcast pending across restart and releases all destinations at its scheduled time', t => {
  const directory = mkdtempSync(join(tmpdir(), 'relaydesk-scheduled-'))
  const path = join(directory, 'relaydesk.sqlite')
  const key = Buffer.alloc(32, 42)
  const before = new SqliteStore(path, key)
  before.connect(account)
  before.replaceGroups(account.id, groups)
  const due = timestamp + 5000
  const firstRelay = new Relay(before, new DemoPlatform(), () => 'unused', () => timestamp)
  assert.throws(() => firstRelay.enqueue('past', plain('Reminder'), ['demo:a'], timestamp), /future/)
  firstRelay.enqueue('scheduled', plain('Reminder'), groups.map(group => group.id), due)
  before.close()

  const store = new SqliteStore(path, key)
  t.after(() => {
    store.close()
    rmSync(directory, { recursive: true, force: true })
  })
  store.recover()
  assert.equal(store.claim(due - 1), null)
  assert.equal(store.history(account.id)[0].scheduledAt, due)
  assert.equal(store.history(account.id)[0].canCancel, true)
  assert.equal(store.claim(due)?.destination.id, 'demo:a')
  const currentRelay = new Relay(store, new DemoPlatform(), () => 'unused', () => due)
  currentRelay.enqueue('scheduled', plain('Reminder'), groups.map(group => group.id), due)
  assert.throws(() => currentRelay.cancelScheduled('scheduled'), /already started/)
  assert.equal(store.claim(due)?.destination.id, 'demo:b')
})

test('cancels every scheduled recipient and prevents delivery after the original time', t => {
  const store = setup()
  t.after(() => store.close())
  const relay = new Relay(store, new DemoPlatform(), () => 'unused', () => timestamp)
  const due = timestamp + 5000
  relay.enqueue('cancel-me', plain('Reminder'), groups.map(group => group.id), due)
  assert.equal(store.cancelScheduled('different-account', 'cancel-me'), 'missing')
  relay.cancelScheduled('cancel-me')
  relay.cancelScheduled('cancel-me')
  assert.equal(store.claim(due), null)
  const [result] = relay.state().history
  assert.equal(result.canCancel, false)
  assert.deepEqual(result.deliveries.map(delivery => delivery.status), ['cancelled', 'cancelled'])
})

test('blocks cancellation once any scheduled recipient has already been attempted', t => {
  const store = setup()
  t.after(() => store.close())
  const due = timestamp + 5000
  store.enqueue(account.id, 'rate-limited', plain('Reminder'), groups, timestamp, due)
  const work = store.claim(due)
  assert.ok(work)
  store.finish(work, { kind: 'wait', seconds: 10, detail: 'Wait before retrying.' }, due)
  assert.equal(store.history(account.id)[0].canCancel, false)
  assert.equal(store.cancelScheduled(account.id, 'rate-limited'), 'started')
})

test('keeps an older pending schedule visible beyond the recent history window', t => {
  const store = setup()
  t.after(() => store.close())
  store.enqueue(account.id, 'upcoming', plain('Scheduled'), groups, timestamp, timestamp + 5000)
  for (let index = 1; index <= 31; index++) {
    store.enqueue(account.id, 'immediate-' + index, plain('Send now'), groups, timestamp + index)
  }
  const history = store.history(account.id)
  assert.equal(history.length, 31)
  assert.equal(history[0].id, 'upcoming')
  assert.equal(history[0].canCancel, true)
})
