import MarkdownIt from 'markdown-it'
import type { DraftFormat, Message, MessageMark, MessageStyle } from '../../../domain/message.ts'

export function webUrl(value: string) {
  if (!/^https?:\/\//i.test(value)) return null
  try {
    const url = new URL(value)
    return url.hostname && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

const parser = new MarkdownIt({ html: false }).disable(['image', 'autolink'])
parser.validateLink = value => webUrl(value) !== null

const styles: Record<string, MessageStyle | undefined> = {
  strong_open: 'bold', em_open: 'italic', s_open: 'strike', link_open: 'link',
}

export function formatDraft(raw: string, format: DraftFormat, supported: readonly MessageStyle[]): Message {
  if (format === 'plain' || supported.length === 0) return { text: raw, marks: [] }

  let text = ''
  const marks: MessageMark[] = []
  const open: { kind: MessageStyle; offset: number; url: string | null }[] = []
  const tokens = parser.parseInline(raw, {})[0]?.children ?? []

  // Telegram requires the count in UTF-16 code units and excludes trailing whitespace from each entity.
  const addMark = (kind: MessageStyle, offset: number, url: string | null = null) => {
    const length = text.slice(offset).trimEnd().length
    if (!length || !supported.includes(kind)) return
    if (kind === 'link') {
      if (url) marks.push({ kind, offset, length, url })
    } else {
      marks.push({ kind, offset, length })
    }
  }

  for (const token of tokens) {
    const kind = styles[token.type]
    if (kind) {
      open.push({ kind, offset: text.length, url: webUrl(String(token.attrGet('href') ?? '')) })
    } else if (token.nesting === -1) {
      const mark = open.pop()
      if (mark) addMark(mark.kind, mark.offset, mark.url)
    } else if (token.type === 'softbreak' || token.type === 'hardbreak') {
      text += '\n'
    } else {
      const offset = text.length
      text += token.content
      // Telegram code entities must stand alone.
      if (token.type === 'code_inline' && open.length === 0) addMark('code', offset)
    }
  }

  marks.sort((left, right) => left.offset - right.offset || right.length - left.length)
  return { text, marks }
}
