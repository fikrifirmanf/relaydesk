import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { Composer, MessageText } from './composer.tsx'
import { formatDraft } from '../src/adapters/in/composer/markdown.ts'
import type { DraftFormat, Message } from '../src/domain/message.ts'
import type { Relay } from '../src/application/relay.ts'
import type { Broadcast, DeliveryStatus, Destination, SavedList } from '../src/domain/publishing.ts'
import './style.css'

type Dashboard = ReturnType<Relay['state']>
type Review = { id: string; text: string; format: DraftFormat; message: Message; groups: Destination[] }
type View = 'broadcast' | 'history'

async function load(signal?: AbortSignal): Promise<Dashboard> {
  const response = await fetch('/api/state', { signal })
  if (!response.ok) throw new Error('Could not load Relaydesk. Check that the local server is running.')
  return response.json()
}

async function post(path: string, data: object = {}) {
  const response = await fetch('/api/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'Could not save your change. Try again.')
}

function Modal({ title, children, onClose }: { title: string; children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => { dialog?.close() }
  }, [])
  return (
    <dialog ref={ref} aria-label={title} onCancel={event => { event.preventDefault(); onClose() }}>
      <h2>{title}</h2>
      {children}
    </dialog>
  )
}

function GroupChoices({
  groups, ids, onChange, disabled = false,
}: {
  groups: Destination[]; ids: string[]; onChange: (ids: string[]) => void; disabled?: boolean
}) {
  const checked = new Set(ids)
  return (
    <ul className="group-list">
      {groups.map(group => (
        <li key={group.id}>
          <label className="group-row">
            <span className="group-mark" aria-hidden="true">{group.title.slice(0, 1).toUpperCase()}</span>
            <span className="group-title" title={group.title}>{group.title}</span>
            <input type="checkbox" checked={checked.has(group.id)} disabled={disabled}
              onChange={event => onChange(event.target.checked ? [...ids, group.id] : ids.filter(id => id !== group.id))} />
          </label>
        </li>
      ))}
    </ul>
  )
}

function EditList({ list, groups, busy, error, onClose, onSave }: {
  list: SavedList; groups: Destination[]; busy: boolean; error: string
  onClose: () => void; onSave: (name: string, ids: string[]) => void
}) {
  const [name, setName] = useState(list.name)
  const [ids, setIds] = useState(list.destinationIds)
  const [search, setSearch] = useState('')
  const selected = new Set(ids)
  const visible = groups.filter(group => group.title.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const availableCount = groups.filter(group => selected.has(group.id)).length
  const missing = ids.length - availableCount
  return (
    <Modal title="Edit saved list" onClose={onClose}>
      <form className="list-edit-form" onSubmit={event => {
        event.preventDefault()
        onSave(name, ids)
      }}>
        <div>
          <label htmlFor="edit-list-name">List name</label>
          <input id="edit-list-name" autoFocus value={name} maxLength={80} disabled={busy}
            onChange={event => setName(event.target.value)} />
        </div>
        {groups.length > 0 && (
          <div>
            <label htmlFor="edit-group-search">Search groups</label>
            <input id="edit-group-search" type="search" value={search} disabled={busy}
              onChange={event => setSearch(event.target.value)} />
          </div>
        )}
        {visible.length > 0 ? <GroupChoices groups={visible} ids={ids} onChange={setIds} disabled={busy} /> :
          <p className="muted">{groups.length ? 'No groups match your search.' : 'No writable groups are available right now.'}</p>}
        <div className="list-edit-count">
          <span role="status">{availableCount} writable {availableCount === 1 ? 'group' : 'groups'} selected</span>
          {missing > 0 && (
            <div>
              <span>{missing} unavailable {missing === 1 ? 'group' : 'groups'} will stay in this list.</span>
              <button type="button" className="button quiet" disabled={busy} onClick={() => {
                setIds(groups.filter(group => selected.has(group.id)).map(group => group.id))
              }}>Remove unavailable groups</button>
            </div>
          )}
        </div>
        {error && <p className="alert" role="alert">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="button quiet" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="button primary" disabled={busy || !name.trim() || !ids.length}>Save changes</button>
        </div>
      </form>
    </Modal>
  )
}

const statusNames: Record<DeliveryStatus, string> = {
  queued: 'Queued', sending: 'Sending', sent: 'Sent', failed: 'Failed', uncertain: 'Delivery uncertain', cancelled: 'Cancelled',
}
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const timeZone = timestamp.resolvedOptions().timeZone

function localDateTime(date: Date) {
  const pad = (part: number) => String(part).padStart(2, '0')
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') +
    'T' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

function scheduleTime(value: string) {
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && localDateTime(date) === value ? date.getTime() : null
}

function History({ broadcasts, busy, onCancel }: {
  broadcasts: Broadcast[]; busy: boolean; onCancel: (broadcast: Broadcast) => void
}) {
  if (broadcasts.length === 0) {
    return <section className="panel history"><p className="muted">Your broadcasts and delivery results will appear here after you send a message.</p></section>
  }
  return (
    <section className="history" aria-label="Scheduled and recent broadcasts">
      {broadcasts.map(broadcast => {
        const sent = broadcast.deliveries.filter(delivery => delivery.status === 'sent').length
        const cancelled = broadcast.deliveries.every(delivery => delivery.status === 'cancelled')
        const date = broadcast.scheduledAt ?? broadcast.createdAt
        const isoDate = new Date(date).toISOString()
        const result = cancelled ? 'Cancelled' : broadcast.canCancel
          ? 'Scheduled' : sent + ' of ' + broadcast.deliveries.length + ' sent'
        return (
          <article key={broadcast.id} className="panel broadcast-result">
            <details>
              <summary>
                <span className="result-message">{broadcast.message.text}</span>
                <time className="result-date" dateTime={isoDate}>{timestamp.format(date)}</time>
                <span className={'result-count' + (broadcast.canCancel ? ' scheduled-result' : '')}>{result}</span>
              </summary>
              <div className="history-message"><MessageText message={broadcast.message} /></div>
              <ul className="delivery-list">
                {broadcast.deliveries.map(delivery => (
                  <li key={delivery.id}>
                    <div><strong>{delivery.title}</strong>{delivery.detail && <p className="muted">{delivery.detail}</p>}</div>
                    <span className={`status ${delivery.status}`}>{statusNames[delivery.status]}</span>
                  </li>
                ))}
              </ul>
            </details>
            {broadcast.canCancel && (
              <div className="scheduled-actions">
                <span>{broadcast.deliveries.length} {broadcast.deliveries.length === 1 ? 'group' : 'groups'}</span>
                <button className="button quiet" disabled={busy} onClick={() => onCancel(broadcast)}>Cancel broadcast</button>
              </div>
            )}
          </article>
        )
      })}
    </section>
  )
}

function App() {
  const [data, setData] = useState<Dashboard>()
  const [loadError, setLoadError] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [view, setView] = useState<View>('broadcast')
  const [text, setText] = useState('')
  const [format, setFormat] = useState<DraftFormat>('markdown')
  const [ids, setIds] = useState<string[]>([])
  const [filter, setFilter] = useState('')
  const [listName, setListName] = useState('')
  const [activeList, setActiveList] = useState('')
  const [saving, setSaving] = useState(false)
  const [editingList, setEditingList] = useState<SavedList>()
  const [removingListId, setRemovingListId] = useState('')
  const [review, setReview] = useState<Review>()
  const [schedule, setSchedule] = useState(false)
  const [sendAt, setSendAt] = useState('')
  const [minSchedule, setMinSchedule] = useState('')
  const [cancelling, setCancelling] = useState<Broadcast>()
  const [password, setPassword] = useState('')
  const mutation = useRef(false)

  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const state = await load(controller.signal)
        if (!controller.signal.aborted) {
          setData(state)
          setLoadError('')
        }
      } catch (failure) {
        if (!controller.signal.aborted) setLoadError(failure instanceof Error ? failure.message : 'Could not connect.')
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => { void poll() }, 1000)
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [])

  async function run(path: string, payload: object = {}, then?: () => void) {
    if (mutation.current) return
    mutation.current = true
    setBusy(true)
    setError('')
    setNotice('')
    try {
      await post(path, payload)
      then?.()
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not complete this action.')
    } finally {
      mutation.current = false
      setBusy(false)
    }
  }

  const groups = data?.groups ?? []
  const selected = groups.filter(group => ids.includes(group.id))
  const displayed = groups.filter(group => group.title.toLocaleLowerCase().includes(filter.toLocaleLowerCase().trim()))
  const demo = data?.platform === 'demo'
  const account = data?.account
  const login = data?.login
  const refresh = data?.refresh
  const supported = data?.formatting ?? []
  const message = formatDraft(text, format, supported)
  const removingList = data?.lists.find(list => list.id === removingListId)

  function choose(next: string[]) {
    setIds(next)
    setActiveList('')
    setNotice('')
  }

  function pickList(id: string) {
    setActiveList(id)
    setNotice('')
    const list = data?.lists.find(item => item.id === id)
    if (!list) return
    setFilter('')
    const available = groups.filter(group => list.destinationIds.includes(group.id))
    setIds(available.map(group => group.id))
    const missing = list.destinationIds.length - available.length
    if (missing) setNotice(`${missing} saved ${missing === 1 ? 'group is' : 'groups are'} no longer available.`)
  }

  function submitPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = password
    setPassword('')
    void run('password', { password: value })
  }

  function submitList(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void run('lists', { name: listName, ids: selected.map(group => group.id) }, () => {
      setSaving(false)
      setListName('')
      setNotice('Group list saved.')
    })
  }

  function send() {
    if (!review) return
    const scheduledAt = schedule ? scheduleTime(sendAt) : null
    if (schedule && (scheduledAt === null || scheduledAt <= Date.now())) {
      setError('Choose a valid date and time in the future.')
      return
    }
    void run('send', {
      id: review.id, text: review.text, format: review.format, ids: review.groups.map(group => group.id),
      scheduledAt: scheduledAt ?? undefined,
    }, () => {
      setReview(undefined)
      setText('')
      setView('history')
      setSchedule(false)
      setSendAt('')
      setNotice(scheduledAt === null ? 'Broadcast queued.' : 'Broadcast scheduled for ' + timestamp.format(scheduledAt) + '.')
    })
  }

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark" aria-hidden="true"><i /><i /><i /></span>Relaydesk</div>
        <nav aria-label="Workspace">
          <button aria-current={view === 'broadcast' ? 'page' : undefined} onClick={() => { setView('broadcast'); setNotice('') }}>
            <span className="nav-icon compose-icon" aria-hidden="true" /> Broadcast
          </button>
          <button aria-current={view === 'history' ? 'page' : undefined} onClick={() => { setView('history'); setNotice('') }}>
            <span className="nav-icon history-icon" aria-hidden="true" /> Delivery history
          </button>
        </nav>
        <div className="sidebar-foot"><span className={account ? 'dot online' : 'dot'} />{account ? account.label : 'Local workspace'}</div>
      </aside>
      <main>
        <header className="topbar">
          <span>Workspace <span className="slash">/</span> {view === 'broadcast' ? 'Broadcast' : 'Delivery history'}</span>
          {data && <span className="platform-label">{demo ? 'Demo mode' : 'Telegram'}</span>}
        </header>
        <div className="workspace">
          <div className="page-intro">
            <h1>{view === 'broadcast' ? 'New broadcast' : 'Delivery history'}</h1>
            <p>{view === 'broadcast' ? 'Write a message and send it to the groups you choose.' : 'Manage scheduled broadcasts and see your delivery results.'}</p>
          </div>
          {loadError && <p className="alert" role="alert">{loadError} Reconnecting automatically.</p>}
          {error && !review && !cancelling && !saving && !editingList && !removingList && login?.kind !== 'password' && <p className="alert" role="alert">{error}</p>}
          {notice && <p className="notice" role="status">{notice}</p>}
          {!data && !loadError && <div className="panel skeleton" role="status">Loading your workspace…</div>}
          {data && view === 'history' && <History broadcasts={data.history} busy={busy} onCancel={broadcast => { setError(''); setCancelling(broadcast) }} />}
          {data && view === 'broadcast' && (
            <>
              <section className="connection" aria-label="Account connection">
                <span className="platform-mark" aria-hidden="true">↗</span>
                <div className="connection-copy">
                  <strong>{demo ? 'Demo workspace' : 'Telegram account'}</strong>
                  <span>{account ? (demo ? 'Sample groups · Sends are simulated' : account.label) : demo ? 'Try broadcasting with sample groups' : 'Connect your account to find writable groups'}</span>
                </div>
                {account ? <span className="connected"><i className="dot online" />{demo ? 'Demo ready' : 'Connected'}</span> :
                  <button className="button secondary" disabled={busy || (login?.kind !== 'idle' && login?.kind !== 'error')} onClick={() => { void run('connect') }}>
                    {demo ? 'Start demo' : 'Connect Telegram'}
                  </button>}
              </section>
              {login?.kind === 'error' && <p className="alert" role="alert">{login.message}</p>}
              {(login?.kind === 'connecting' || login?.kind === 'qr' || login?.kind === 'password') && (
                <Modal title="Connect Telegram" onClose={() => { void run('cancel-connect') }}>
                  {login.kind === 'connecting' && <p role="status">Waiting for Telegram…</p>}
                  {login.kind === 'qr' && (
                    <>
                      <p>In Telegram, open Settings → Devices → Link Desktop Device and scan this code.</p>
                      <img className="qr" src={login.url} alt="Telegram account sign-in QR code" width="244" height="244" />
                    </>
                  )}
                  {login.kind === 'password' && (
                    <form onSubmit={submitPassword}>
                      {error && <p className="alert" role="alert">{error}</p>}
                      <label htmlFor="telegram-password">Telegram two-step password</label>
                      <input id="telegram-password" type="password" autoComplete="current-password" value={password} onChange={event => setPassword(event.target.value)} />
                      <button className="button primary" disabled={!password || busy}>Continue</button>
                    </form>
                  )}
                  <button className="button quiet" onClick={() => { void run('cancel-connect') }}>Cancel</button>
                </Modal>
              )}
              <div className="editor">
                <Composer text={text} setText={setText} format={format} setFormat={setFormat}
                  supported={supported} message={message} selectedCount={selected.length} busy={busy}
                  review={() => {
                    setError('')
                    setMinSchedule(localDateTime(new Date(Date.now() + 60_000)))
                    setReview({ id: crypto.randomUUID(), text, format, message, groups: selected })
                  }} />
                <section className="panel audience">
                  <div className="section-head">
                    <div><h2>Destinations</h2><p className="muted">{account ? `${groups.length} writable groups` : 'Telegram groups'}</p></div>
                    {account && <button className="button quiet" disabled={busy || refresh?.kind === 'loading'} onClick={() => { void run('refresh') }}>Refresh</button>}
                  </div>
                  {!account && <p className="empty">Connect an account to select groups and save recipient lists.</p>}
                  {refresh?.kind === 'loading' && <p className="muted" role="status">Refreshing groups…</p>}
                  {refresh?.kind === 'error' && <p className="alert" role="alert">{refresh.message}</p>}
                  {account && groups.length === 0 && refresh?.kind === 'idle' && <p className="empty">Writable groups will appear here after you join them in Telegram and refresh.</p>}
                  {(groups.length > 0 || data.lists.length > 0) && (
                      <section className="saved-lists" aria-labelledby="saved-lists-heading">
                        <div className="saved-lists-head">
                          <h3 id="saved-lists-heading">Saved lists</h3>
                          <button className="button quiet" disabled={selected.length === 0}
                            onClick={() => { setError(''); setSaving(true) }}>Save selection</button>
                        </div>
                        {data.lists.length === 0 ? (
                          <p className="muted saved-empty">Select groups and save them for your next broadcast.</p>
                        ) : (
                          <ul className="saved-sets">
                            {data.lists.map(list => (
                              <li key={list.id} className="saved-set">
                                <button className="saved-pick" type="button" aria-pressed={activeList === list.id}
                                  onClick={() => pickList(list.id)}>
                                  <span className="list-icon" aria-hidden="true" />
                                  <span className="list-title" title={list.name}>{list.name}</span>
                                  <span className="list-count">{list.destinationIds.length} {list.destinationIds.length === 1 ? 'group' : 'groups'}</span>
                                </button>
                                <button className="saved-edit" type="button" aria-label={'Edit list ' + list.name}
                                  onClick={() => { setError(''); setEditingList(list) }}>Edit</button>
                                <button className="saved-remove" type="button" aria-label={'Delete list ' + list.name}
                                  onClick={() => { setError(''); setRemovingListId(list.id) }}>×</button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                  )}
                  {groups.length > 0 && (
                    <>
                      <label className="sr-only" htmlFor="group-search">Search groups</label>
                      <input className="search" id="group-search" type="search" placeholder="Search groups" value={filter} onChange={event => setFilter(event.target.value)} />
                      <div className="selection-controls">
                        <button className="button quiet" onClick={() => choose(groups.map(group => group.id))}>Select all groups</button>
                        <button className="button quiet" disabled={!ids.length} onClick={() => choose([])}>Clear</button>
                      </div>
                      <GroupChoices groups={displayed} ids={ids} onChange={choose} />
                      {displayed.length === 0 && <p className="empty">No groups match your search.</p>}
                    </>
                  )}
                </section>
              </div>
            </>
          )}
        </div>
      </main>
      {saving && (
        <Modal title="Save group list" onClose={() => { if (!busy) setSaving(false) }}>
          <p>{selected.length} selected {selected.length === 1 ? 'group' : 'groups'} will be saved for your next broadcast.</p>
          {error && <p className="alert" role="alert">{error}</p>}
          <form onSubmit={submitList}>
            <label htmlFor="list-name">List name</label>
            <input id="list-name" value={listName} maxLength={80} onChange={event => setListName(event.target.value)} />
            <div className="modal-actions">
              <button type="button" className="button quiet" disabled={busy} onClick={() => setSaving(false)}>Cancel</button>
              <button className="button primary" disabled={!listName.trim() || busy}>Save list</button>
            </div>
          </form>
        </Modal>
      )}
      {editingList && (
        <EditList list={editingList} groups={groups} busy={busy} error={error}
          onClose={() => { if (!busy) { setEditingList(undefined); setError('') } }}
          onSave={(name, destinationIds) => {
            void run('edit-list', { id: editingList.id, name, ids: destinationIds }, () => {
              if (activeList === editingList.id) {
                const updated = new Set(destinationIds)
                setIds(groups.filter(group => updated.has(group.id)).map(group => group.id))
              }
              setEditingList(undefined)
              setNotice('Saved list updated.')
            })
          }} />
      )}
      {removingList && (
        <Modal title="Delete saved list" onClose={() => { if (!busy) setRemovingListId('') }}>
          <p>Delete {removingList.name} from your saved lists?</p>
          {error && <p className="alert" role="alert">{error}</p>}
          <div className="modal-actions">
            <button className="button quiet" disabled={busy} onClick={() => setRemovingListId('')}>Cancel</button>
            <button className="button danger" disabled={busy} onClick={() => {
              void run('delete-list', { id: removingList.id }, () => {
                if (activeList === removingList.id) setActiveList('')
                setRemovingListId('')
                setNotice('Saved list deleted.')
              })
            }}>Delete list</button>
          </div>
        </Modal>
      )}
      {cancelling && (
        <Modal title="Cancel scheduled broadcast" onClose={() => { if (!busy) { setCancelling(undefined); setError('') } }}>
          {cancelling.scheduledAt !== null && <p>Cancel the broadcast set for {timestamp.format(cancelling.scheduledAt)}?</p>}
          {error && <p className="alert" role="alert">{error}</p>}
          <div className="modal-actions">
            <button className="button quiet" disabled={busy} onClick={() => { setCancelling(undefined); setError('') }}>Keep scheduled</button>
            <button className="button danger" disabled={busy} onClick={() => {
              void run('cancel-broadcast', { id: cancelling.id }, () => {
                setCancelling(undefined)
                setNotice('Broadcast cancelled.')
              })
            }}>Cancel broadcast</button>
          </div>
        </Modal>
      )}
      {review && (
        <Modal title="Review broadcast" onClose={() => { if (!busy) setReview(undefined) }}>
          <p>{demo ? 'This demo simulates delivery.' : `Sending from ${account?.label}.`}</p>
          <div className="review-text message-preview"><MessageText message={review.message} /></div>
          <h3>{review.groups.length} {review.groups.length === 1 ? 'group' : 'groups'}</h3>
          <ul className="review-groups">{review.groups.map(group => <li key={group.id}>{group.title}</li>)}</ul>
          <fieldset className="broadcast-timing" disabled={busy}>
            <legend>When to send</legend>
            <div className="timing-options">
              <label className="timing-choice"><input type="radio" name="send-timing" checked={!schedule}
                onChange={() => { setSchedule(false); setError('') }} />Send now</label>
              <label className="timing-choice"><input type="radio" name="send-timing" checked={schedule}
                onChange={() => { setSchedule(true); setError('') }} />Schedule for later</label>
            </div>
            {schedule && (
              <div className="schedule-input">
                <label htmlFor="broadcast-schedule">Date and time</label>
                <input id="broadcast-schedule" type="datetime-local" min={minSchedule} value={sendAt}
                  onChange={event => { setSendAt(event.target.value); setError('') }} />
                <p className="muted">Time zone {timeZone}. If Relaydesk is offline when this is due, it sends after restart.</p>
              </div>
            )}
          </fieldset>
          {error && <p className="alert" role="alert">{error}</p>}
          <div className="modal-actions">
            <button className="button quiet" disabled={busy} onClick={() => setReview(undefined)}>Back to draft</button>
            <button className="button primary" disabled={busy || (schedule && !sendAt)} onClick={send}>
              {busy ? 'Queuing…' : schedule ? 'Schedule broadcast' : `Send to ${review.groups.length} ${review.groups.length === 1 ? 'group' : 'groups'}`}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

const root = document.getElementById('root')
if (root) createRoot(root).render(<App />)
