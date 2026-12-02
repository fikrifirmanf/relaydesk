import assert from 'node:assert/strict'
import test from 'node:test'
import { formatDraft } from '../src/adapters/in/composer/markdown.ts'
import { messageStyles } from '../src/domain/message.ts'

test('parses formatted text with Telegram offsets after an emoji', () => {
  const draft = '📣 **Meeting**\n*Tomorrow* ~~today~~ `Room 2` [Map](https://example.com/map)'
  const message = formatDraft(draft, 'markdown', messageStyles)
  assert.equal(message.text, '📣 Meeting\nTomorrow today Room 2 Map')
  assert.deepEqual(message.marks, [
    { kind: 'bold', offset: 3, length: 7 },
    { kind: 'italic', offset: 11, length: 8 },
    { kind: 'strike', offset: 20, length: 5 },
    { kind: 'code', offset: 26, length: 6 },
    { kind: 'link', offset: 33, length: 3, url: 'https://example.com/map' },
  ])
})

test('keeps HTML literal and does not create a link for an unsafe URL', () => {
  const draft = '<b>hello</b> [unsafe](javascript:alert(1))'
  assert.deepEqual(formatDraft(draft, 'markdown', messageStyles), { text: draft, marks: [] })
})

test('respects platform capabilities and preserves plaintext drafts', () => {
  assert.deepEqual(formatDraft('**literal**', 'plain', messageStyles), { text: '**literal**', marks: [] })
  assert.deepEqual(formatDraft('**bold** and *italic*', 'markdown', ['bold']), {
    text: 'bold and italic', marks: [{ kind: 'bold', offset: 0, length: 4 }],
  })
  assert.deepEqual(formatDraft('**literal**', 'markdown', []), { text: '**literal**', marks: [] })
})
