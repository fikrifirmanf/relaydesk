import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { ConnectedAccount, PublishingStore, Work } from '../../application/ports.ts'
import type { Message, MessageMark } from '../../domain/message.ts'
import type { Broadcast, DeliveryResult, DeliveryStatus, Destination, SavedList } from '../../domain/publishing.ts'

type AccountRow = { id: string; platform: string; label: string; secret: string }
type HistoryRow = { id: string; text: string; marks: string; created: number; scheduled_at: number | null; can_cancel: number; deliveries: string }
type WorkRow = AccountRow & { delivery_id: string; group_id: string; title: string; text: string; marks: string; attempts: number }

export class SqliteStore implements PublishingStore {
  private readonly db: DatabaseSync

  constructor(path: string, private readonly key: Buffer) {
    this.db = new DatabaseSync(path)
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 3000;
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY, platform TEXT NOT NULL UNIQUE, label TEXT NOT NULL, secret TEXT NOT NULL,
        groups_json TEXT NOT NULL DEFAULT '[]', available_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS saved_lists (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), name TEXT NOT NULL,
        group_ids TEXT NOT NULL, created INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS broadcasts (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), text TEXT NOT NULL,
        created INTEGER NOT NULL, groups_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS deliveries (
        id TEXT PRIMARY KEY, broadcast_id TEXT NOT NULL REFERENCES broadcasts(id),
        group_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
        attempts INTEGER NOT NULL DEFAULT 0, available_at INTEGER NOT NULL, detail TEXT,
        UNIQUE (broadcast_id, group_id)
      );
      CREATE INDEX IF NOT EXISTS delivery_queue ON deliveries(status, available_at);
      CREATE INDEX IF NOT EXISTS broadcast_history ON broadcasts(account_id, created DESC);
    `)
    // Existing broadcasts and queued deliveries were stored as plain text.
    const columns = this.db.prepare('PRAGMA table_info(broadcasts)').all().map(column => column.name)
    if (!columns.includes('marks')) {
      this.db.exec("ALTER TABLE broadcasts ADD COLUMN marks TEXT NOT NULL DEFAULT '[]'")
    }
    if (!columns.includes('scheduled_at')) {
      this.db.exec('ALTER TABLE broadcasts ADD COLUMN scheduled_at INTEGER')
    }
  }

  account() {
    const row = this.db.prepare('SELECT id, platform, label, secret FROM accounts LIMIT 1').get() as AccountRow | undefined
    return row ? this.decode(row) : null
  }

  connect(account: ConnectedAccount) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(Buffer.from(account.id))
    const ciphertext = Buffer.concat([cipher.update(account.credential, 'utf8'), cipher.final()])
    const secret = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')
    this.db.prepare('INSERT INTO accounts(id, platform, label, secret) VALUES (?, ?, ?, ?)').run(
      account.id, account.platform, account.label, secret,
    )
  }

  groups(accountId: string): Destination[] {
    const row = this.db.prepare('SELECT groups_json FROM accounts WHERE id = ?').get(accountId)
    return row ? JSON.parse(String(row.groups_json)) : []
  }

  replaceGroups(accountId: string, groups: Destination[]) {
    this.db.prepare('UPDATE accounts SET groups_json = ? WHERE id = ?').run(JSON.stringify(groups), accountId)
  }

  lists(accountId: string): SavedList[] {
    return this.db.prepare(
      'SELECT id, name, group_ids FROM saved_lists WHERE account_id = ? ORDER BY created DESC, id LIMIT 200',
    ).all(accountId).map(readList)
  }

  list(accountId: string, id: string) {
    const row = this.db.prepare('SELECT id, name, group_ids FROM saved_lists WHERE account_id = ? AND id = ?').get(accountId, id)
    return row ? readList(row) : null
  }

  updateList(accountId: string, list: SavedList) {
    return this.db.prepare('UPDATE saved_lists SET name = ?, group_ids = ? WHERE account_id = ? AND id = ?').run(
      list.name, JSON.stringify(list.destinationIds), accountId, list.id,
    ).changes === 1
  }

  saveList(accountId: string, list: SavedList) {
    this.db.prepare('INSERT INTO saved_lists(id, account_id, name, group_ids, created) VALUES (?, ?, ?, ?, ?)').run(
      list.id, accountId, list.name, JSON.stringify(list.destinationIds), Date.now(),
    )
  }

  deleteList(accountId: string, id: string) {
    this.db.prepare('DELETE FROM saved_lists WHERE account_id = ? AND id = ?').run(accountId, id)
  }

  enqueue(accountId: string, id: string, message: Message, groups: Destination[], now: number, scheduledAt?: number) {
    const snapshot = JSON.stringify(groups)
    const marks = JSON.stringify(message.marks)
    const schedule = scheduledAt ?? null
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.db.prepare(
        'SELECT account_id, text, marks, groups_json, scheduled_at FROM broadcasts WHERE id = ?',
      ).get(id)
      if (existing) {
        const saved: Destination[] = JSON.parse(String(existing.groups_json))
        const matchingIds = JSON.stringify(saved.map(group => group.id).sort()) === JSON.stringify(groups.map(group => group.id).sort())
        const matches = existing.account_id === accountId && existing.text === message.text &&
          existing.marks === marks && existing.scheduled_at === schedule && matchingIds
        this.db.exec('COMMIT')
        return matches ? 'accepted' : 'conflict'
      }
      if (schedule !== null && schedule <= now) {
        this.db.exec('COMMIT')
        return 'past'
      }
      this.db.prepare(
        'INSERT INTO broadcasts(id, account_id, text, marks, created, groups_json, scheduled_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(id, accountId, message.text, marks, now, snapshot, schedule)
      this.db.prepare(`
        INSERT INTO deliveries(id, broadcast_id, group_id, title, available_at)
        SELECT ? || ':' || json_extract(value, '$.id'), ?, json_extract(value, '$.id'), json_extract(value, '$.title'), ?
        FROM json_each(?)
      `).run(id, id, schedule ?? now, snapshot)
      this.db.exec('COMMIT')
      return 'accepted'
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  cancelScheduled(accountId: string, id: string) {
    const updated = this.db.prepare(`
      UPDATE deliveries SET status = 'cancelled'
      WHERE broadcast_id = ? AND status = 'queued'
        AND EXISTS (SELECT 1 FROM broadcasts WHERE id = ? AND account_id = ? AND scheduled_at IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM deliveries WHERE broadcast_id = ? AND (status <> 'queued' OR attempts > 0)
        )
    `).run(id, id, accountId, id)
    if (updated.changes) return 'cancelled'
    const current = this.db.prepare(`
      SELECT d.status FROM broadcasts b JOIN deliveries d ON d.broadcast_id = b.id
      WHERE b.id = ? AND b.account_id = ? AND b.scheduled_at IS NOT NULL
      LIMIT 1
    `).get(id, accountId)
    if (!current) return 'missing'
    return current.status === 'cancelled' ? 'cancelled' : 'started'
  }

  history(accountId: string): Broadcast[] {
    // Keep pending schedules visible even when they fall outside the recent history.
    const rows = this.db.prepare(`
      WITH recent AS (
        SELECT id FROM broadcasts WHERE account_id = ? ORDER BY created DESC, rowid DESC LIMIT 30
      ), upcoming AS (
        SELECT b.id FROM broadcasts b WHERE b.account_id = ? AND b.scheduled_at IS NOT NULL
          AND EXISTS (SELECT 1 FROM deliveries WHERE broadcast_id = b.id AND status IN ('queued', 'sending'))
      )
      SELECT b.id, b.text, b.marks, b.created, b.scheduled_at,
        b.scheduled_at IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM deliveries WHERE broadcast_id = b.id AND (status <> 'queued' OR attempts > 0)
        ) AS can_cancel,
        (SELECT json_group_array(json_object('id', group_id, 'title', title, 'status', status, 'detail', detail) ORDER BY rowid)
          FROM deliveries WHERE broadcast_id = b.id) AS deliveries
      FROM broadcasts b WHERE b.id IN (SELECT id FROM recent UNION SELECT id FROM upcoming)
      ORDER BY b.id IN (SELECT id FROM upcoming) DESC,
        CASE WHEN b.id IN (SELECT id FROM upcoming) THEN b.scheduled_at END, b.created DESC, b.rowid DESC
    `).all(accountId, accountId) as HistoryRow[]
    return rows.map(row => ({
      id: row.id, message: readMessage(row), createdAt: row.created, scheduledAt: row.scheduled_at,
      canCancel: Boolean(row.can_cancel), deliveries: JSON.parse(row.deliveries),
    }))
  }

  claim(now: number) {
    const row = this.db.prepare(`
      SELECT d.id AS delivery_id, d.group_id, d.title, d.attempts, b.text, b.marks, a.id, a.label, a.platform, a.secret
      FROM deliveries d JOIN broadcasts b ON b.id = d.broadcast_id JOIN accounts a ON a.id = b.account_id
      WHERE d.status = 'queued' AND d.available_at <= ? AND a.available_at <= ?
      ORDER BY d.available_at, d.rowid LIMIT 1
    `).get(now, now) as WorkRow | undefined
    if (!row) return null
    const account = this.decode(row)
    const claimed = this.db.prepare("UPDATE deliveries SET status = 'sending' WHERE id = ? AND status = 'queued'").run(row.delivery_id)
    return claimed.changes === 1 ? {
      id: row.delivery_id, account, destination: { id: row.group_id, title: row.title },
      message: readMessage(row), attempts: row.attempts,
    } : null
  }

  finish(work: Work, result: DeliveryResult, now: number) {
    const wait = result.kind === 'wait'
    const status: DeliveryStatus = wait ? (work.attempts < 2 ? 'queued' : 'failed') : result.kind
    const delay = wait ? Math.max(1000, result.seconds * 1000) : 1100
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.db.prepare(`
        UPDATE deliveries SET status = ?, detail = ?, attempts = attempts + 1, available_at = ?
        WHERE id = ? AND status = 'sending'
      `).run(status, result.kind === 'sent' ? null : result.detail, now + delay, work.id)
      this.db.prepare('UPDATE accounts SET available_at = ? WHERE id = ?').run(now + delay, work.account.id)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  recover() {
    this.db.prepare("UPDATE deliveries SET status = 'uncertain', detail = ? WHERE status = 'sending'").run(
      'Relaydesk stopped before delivery was confirmed.',
    )
  }

  close() {
    this.db.close()
  }

  private decode(row: AccountRow): ConnectedAccount {
    const packed = Buffer.from(row.secret, 'base64')
    const decipher = createDecipheriv('aes-256-gcm', this.key, packed.subarray(0, 12))
    decipher.setAAD(Buffer.from(row.id))
    decipher.setAuthTag(packed.subarray(12, 28))
    const credential = Buffer.concat([decipher.update(packed.subarray(28)), decipher.final()]).toString('utf8')
    return { id: row.id, platform: row.platform, label: row.label, credential }
  }
}

function readMessage(row: { text: string; marks: string }): Message {
  const marks: MessageMark[] = JSON.parse(row.marks)
  return { text: row.text, marks }
}

function readList(row: Record<string, unknown>): SavedList {
  return { id: String(row.id), name: String(row.name), destinationIds: JSON.parse(String(row.group_ids)) }
}
