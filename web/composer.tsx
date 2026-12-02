import { Fragment, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { webUrl } from '../src/adapters/in/composer/markdown.ts'
import { DRAFT_LIMIT, MESSAGE_LIMIT, type DraftFormat, type Message, type MessageStyle } from '../src/domain/message.ts'

type Selection = { start: number; end: number }
type InlineStyle = Exclude<MessageStyle, 'link'>
const tools: { style: InlineStyle; label: string; icon: string; marker: string }[] = [
  { style: 'bold', label: 'Bold', icon: 'B', marker: '**' },
  { style: 'italic', label: 'Italic', icon: 'I', marker: '*' },
  { style: 'strike', label: 'Strikethrough', icon: 'S', marker: '~~' },
  { style: 'code', label: 'Inline code', icon: '</>', marker: '`' },
]

export function MessageText({ message }: { message: Message }) {
  const boundaries = new Set([0, message.text.length])
  for (const mark of message.marks) {
    boundaries.add(mark.offset)
    boundaries.add(mark.offset + mark.length)
  }
  const points = [...boundaries].sort((left, right) => left - right)
  return points.slice(0, -1).map((start, index) => {
    const end = points[index + 1]
    let content: ReactNode = message.text.slice(start, end)
    for (const mark of message.marks) {
      if (mark.offset > start || mark.offset + mark.length < end) continue
      switch (mark.kind) {
        case 'bold': content = <strong>{content}</strong>; break
        case 'italic': content = <em>{content}</em>; break
        case 'strike': content = <s>{content}</s>; break
        case 'code': content = <code>{content}</code>; break
        case 'link': content = <a href={mark.url} target="_blank" rel="noreferrer">{content}</a>; break
      }
    }
    return <Fragment key={start}>{content}</Fragment>
  })
}

export function Composer({
  text, setText, format, setFormat, supported, message, selectedCount, busy, review,
}: {
  text: string
  setText: (value: string) => void
  format: DraftFormat
  setFormat: (value: DraftFormat) => void
  supported: readonly MessageStyle[]
  message: Message
  selectedCount: number
  busy: boolean
  review: () => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [link, setLink] = useState<{ range: Selection; label: string; url: string }>()
  const [linkError, setLinkError] = useState('')
  const [editError, setEditError] = useState('')
  const markdown = format === 'markdown' && supported.length > 0
  const overLimit = message.text.length > MESSAGE_LIMIT

  function selection(): Selection {
    return { start: field.current?.selectionStart ?? text.length, end: field.current?.selectionEnd ?? text.length }
  }

  function refocus(range: Selection) {
    requestAnimationFrame(() => {
      field.current?.focus()
      field.current?.setSelectionRange(range.start, range.end)
    })
  }

  function replace(range: Selection, value: string, next: Selection) {
    const draft = text.slice(0, range.start) + value + text.slice(range.end)
    if (draft.length > DRAFT_LIMIT) {
      setEditError('The draft is too long for more formatting. Shorten it and try again.')
      return false
    }
    setEditError('')
    setText(draft)
    refocus(next)
    return true
  }

  function wrap(marker: string) {
    const range = selection()
    if (link) setLink(undefined)
    const selected = text.slice(range.start, range.end)
    if (!selected) {
      const cursor = range.start + marker.length
      replace(range, marker + marker, { start: cursor, end: cursor })
      return
    }
    const leading = selected.match(/^\s*/)?.[0] ?? ''
    const trailing = selected.trim() ? selected.match(/\s*$/)?.[0] ?? '' : ''
    const content = selected.trim()
    const start = range.start + leading.length + marker.length
    replace(range, leading + marker + content + marker + trailing, { start, end: start + content.length })
  }

  function submitLink(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!link) return
    const url = webUrl(link.url.trim())
    if (!url) {
      setLinkError('Enter a full link beginning with https:// or http://.')
      return
    }
    const label = link.label.trim().replace(/[\\[\]*_`~]/g, character => '\\' + character)
    const value = '[' + (label || url) + '](<' + url + '>)'
    const cursor = link.range.start + value.length
    if (replace(link.range, value, { start: cursor, end: cursor })) setLink(undefined)
  }

  return (
    <section className="panel composer">
      <div className="section-head">
        <h2>Message</h2>
        {supported.length > 0 && (
          <button type="button" className="button format-toggle" aria-pressed={markdown}
            onClick={() => { setFormat(markdown ? 'plain' : 'markdown'); setLink(undefined); setEditError('') }}>
            Markdown
          </button>
        )}
      </div>
      <div className="message-editor">
        {markdown && (
          <div className="format-tools" role="group" aria-label="Message formatting">
            {tools.filter(tool => supported.includes(tool.style)).map(tool => (
              <button type="button" key={tool.style} className={'format-tool format-' + tool.style}
                aria-label={tool.label} title={tool.label} onClick={() => wrap(tool.marker)}>{tool.icon}</button>
            ))}
            {supported.includes('link') && (
              <button type="button" className="format-tool format-link" aria-label="Insert link"
                aria-expanded={Boolean(link)} onClick={() => {
                  const range = selection()
                  setLink({ range, label: text.slice(range.start, range.end), url: '' })
                  setLinkError('')
                }}>Link</button>
            )}
          </div>
        )}
        {link && (
          <form className="link-form" onSubmit={submitLink}>
            <div><label htmlFor="link-label">Link text</label><input id="link-label" value={link.label}
              onChange={event => setLink({ ...link, label: event.target.value })} /></div>
            <div><label htmlFor="link-url">Web address</label><input id="link-url" type="url" required
              value={link.url} placeholder="https://example.com" autoFocus
              onChange={event => setLink({ ...link, url: event.target.value })} /></div>
            {linkError && <p className="alert" role="alert">{linkError}</p>}
            <div className="link-actions">
              <button type="button" className="button quiet" onClick={() => { setLink(undefined); refocus(link.range) }}>Cancel</button>
              <button className="button secondary">Insert link</button>
            </div>
          </form>
        )}
        <label className="sr-only" htmlFor="broadcast-text">Message text</label>
        <textarea ref={field} id="broadcast-text" value={text} onChange={event => {
          setText(event.target.value)
          setLink(undefined)
          setEditError('')
        }} maxLength={DRAFT_LIMIT} placeholder="Write your message here…" rows={5}
          onKeyDown={event => {
            if (!markdown || (!event.metaKey && !event.ctrlKey) || event.altKey) return
            const key = event.key.toLowerCase()
            if (key === 'b' && supported.includes('bold')) { event.preventDefault(); wrap('**') }
            if (key === 'i' && supported.includes('italic')) { event.preventDefault(); wrap('*') }
          }} />
      </div>
      <div className="draft-meta">
        <span>{markdown ? 'Select text to format it, or type Markdown.' : 'Plain text'}</span>
        <span className={overLimit ? 'over-limit' : undefined}>{message.text.length.toLocaleString()} / 4,096</span>
      </div>
      {editError && <p className="alert" role="alert">{editError}</p>}
      {overLimit && <p className="alert" role="alert">Shorten the message to 4,096 characters.</p>}
      <section className="live-preview" aria-labelledby="preview-heading">
        <h3 id="preview-heading">Live preview</h3>
        <div className="message-preview">
          {message.text.trim() ? <MessageText message={message} /> : <span className="muted">Your formatted message will appear here.</span>}
        </div>
      </section>
      <div className="compose-footer">
        <span>{selectedCount ? selectedCount + (selectedCount === 1 ? ' group selected' : ' groups selected') : 'Choose groups to continue'}</span>
        <button className="button primary" disabled={!message.text.trim() || overLimit || selectedCount === 0 || busy}
          onClick={review}>Review broadcast <span aria-hidden="true">→</span></button>
      </div>
    </section>
  )
}
