import { useMemo, useRef, useState } from 'react'
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage'
import { storage } from '../../firebase'
import { BOT_LIMITS, renderNode, sanitizeBotWithWarnings, DEFAULT_WA_BOT, type BotKind, type BotMediaItem, type BotNode, type BotRouteMode, type WaBotSettings } from '../../../functions/src/waBotLib'
import { ConfirmDialog } from '../../ui/Dialog'
import { EmptyState } from '../../ui'
import { SectionFrame, useDraft, type SectionProps } from './section'
import { addChildNode, botProblems, KIND_LABELS, linkChild, mediaPath, mediaTypeOf, moveChild, newNodeId, orphanIds, removeNode, ROUTE_LABELS, setNode, unlinkChild, upperList, validateMediaFile, WEEKDAYS, parseList } from './waBotEditor'

const KINDS = Object.keys(KIND_LABELS) as BotKind[]
const ADD_KINDS = KINDS.filter(kind => kind !== 'optin')
const num = (value: string) => (value === '' ? NaN : Math.round(Number(value)))
const Counter = ({ value, max }: { value: string | undefined; max: number }) => {
  const length = Array.from(value ?? '').length
  return <small className={length > max ? 'cset-error' : 'hr-muted'} style={{ textAlign: 'left' }}>{length}/{max}</small>
}

function Tree({ bot, id, depth, selected, onSelect, seen }: { bot: WaBotSettings; id: string; depth: number; selected: string; onSelect: (id: string) => void; seen: Set<string> }) {
  const node = bot.nodes[id]
  if (!node) return null
  const again = seen.has(id)
  const nextSeen = new Set(seen).add(id)
  return (
    <>
      <button type="button" className={'wabot-item' + (selected === id ? ' on' : '')} style={{ paddingLeft: 8 + depth * 16 }} aria-current={selected === id} onClick={() => onSelect(id)}>
        {node.title || id}<span className="wabot-kind">{again ? 'see above' : KIND_LABELS[node.kind]}</span>
      </button>
      {!again && [...(node.children ?? []), ...(node.next ? [node.next] : [])].map(child => <Tree key={child} bot={bot} id={child} depth={depth + 1} selected={selected} onSelect={onSelect} seen={nextSeen} />)}
    </>
  )
}

function Phone({ node, bot }: { node: BotNode; bot: WaBotSettings }) {
  const specs = useMemo(() => renderNode(node, bot.nodes), [node, bot])
  return (
    <div className="wabot-phone" aria-label="Phone preview">
      {specs.length === 0 && <p className="hr-muted">Nothing is sent for this step yet.</p>}
      {specs.map((spec, index) => (
        <div className="wabot-bubble" key={index}>
          {spec.kind === 'text' && <p>{spec.body}</p>}
          {spec.kind === 'media' && <p><b>{spec.media.type}</b> {spec.media.filename ?? spec.media.link}{spec.media.caption ? ` · ${spec.media.caption}` : ''}</p>}
          {spec.kind === 'interactive' && <>
            {spec.interactive.header && <b>{spec.interactive.header}</b>}
            <p>{spec.interactive.body}</p>
            {spec.interactive.type === 'button' ? spec.interactive.buttons.map(button => <span className="wabot-btn" key={button.id}>{button.title}</span>) : <>
              <span className="wabot-btn">{spec.interactive.button}</span>
              <ol>{spec.interactive.rows.map(row => <li key={row.id}>{row.title}{row.description ? <small> · {row.description}</small> : null}</li>)}</ol>
            </>}
          </>}
        </div>
      ))}
    </div>
  )
}

function MediaEditor({ node, onChange, notify }: { node: BotNode; onChange: (media: BotMediaItem[]) => void; notify: (message: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [url, setUrl] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const items = node.media ?? []
  const add = (item: BotMediaItem) => {
    if (items.length >= BOT_LIMITS.media) return notify(`At most ${BOT_LIMITS.media} files per step`)
    onChange([...items, item])
  }
  const upload = async (file: File) => {
    const problem = validateMediaFile(file)
    if (problem) return notify(problem)
    setBusy(true)
    try {
      const path = mediaPath(file.name, file.type, Math.random().toString(36).slice(2, 8))
      await uploadBytes(ref(storage, path), file, { contentType: file.type })
      add({ type: mediaTypeOf(file.type), url: await getDownloadURL(ref(storage, path)), storagePath: path, filename: file.name.slice(0, 100) })
    } catch { notify('Upload failed. Check the file and try again.') } finally { setBusy(false) }
  }
  const addUrl = () => {
    if (!/^https:\/\//i.test(url.trim())) return notify('Use a link that starts with https://')
    const type = /\.(mp4)(\?|$)/i.test(url) ? 'video' : /\.(png|jpe?g)(\?|$)/i.test(url) ? 'image' : 'document'
    add({ type, url: url.trim() })
    setUrl('')
  }
  return (
    <div className="cset-list">
      <h3>Files</h3>
      {items.map((item, index) => (
        <div className="cset-row" key={item.url + index}>
          <span className="wabot-kind">{item.type}</span>
          <input aria-label={`File ${index + 1} caption`} placeholder="Caption" value={item.caption ?? ''} onChange={event => onChange(items.map((entry, at) => (at === index ? { ...entry, caption: event.target.value || undefined } : entry)))} />
          <a href={item.url} target="_blank" rel="noreferrer">{item.filename ?? 'Open'}</a>
          <button type="button" className="btn" onClick={() => onChange(items.filter((_, at) => at !== index))}>Remove</button>
        </div>
      ))}
      <div className="cset-row">
        <input ref={input} type="file" hidden accept="image/jpeg,image/png,video/mp4,application/pdf" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file) }} />
        <button type="button" className="btn" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Uploading…' : 'Upload a file'}</button>
        <input aria-label="File link" placeholder="or paste an https:// link" value={url} onChange={event => setUrl(event.target.value)} />
        <button type="button" className="btn" disabled={!url.trim()} onClick={addUrl}>Add link</button>
      </div>
      <small className="hr-muted">JPG or PNG up to 5 MB, MP4 up to 16 MB, PDF up to 100 MB.</small>
    </div>
  )
}

function NodeEditor({ bot, node, change, people, roles, notify, onSelect, askRemove }: { bot: WaBotSettings; node: BotNode; change: (next: WaBotSettings) => void; people: { email: string; name: string }[]; roles: { id: string; label: string }[]; notify: (message: string) => void; onSelect: (id: string) => void; askRemove: (id: string) => void }) {
  const set = (changes: Partial<BotNode>) => change(setNode(bot, node.id, changes))
  const [addKind, setAddKind] = useState<BotKind>('message')
  const [linkId, setLinkId] = useState('')
  const children = node.children ?? []
  const interactive = node.kind === 'optin' || children.length > 0
  const booking = node.booking
  const setBooking = (changes: Partial<NonNullable<BotNode['booking']>>) => booking && set({ booking: { ...booking, ...changes } })
  const setRoute = (changes: Partial<NonNullable<BotNode['booking']>['route']>) => booking && setBooking({ route: { ...booking.route, ...changes } })
  const canHaveChildren = node.kind === 'menu' || node.kind === 'ai'
  const others = Object.values(bot.nodes).filter(other => other.id !== node.id && !children.includes(other.id) && other.id !== bot.optIn.nodeId)
  const isRoot = node.id === bot.rootId
  const locked = isRoot || node.id === bot.optIn.nodeId
  const addChild = () => {
    const id = newNodeId(bot, addKind)
    const next = addChildNode(bot, node.id, addKind, id)
    if (next === bot) return notify(`A menu can have ${BOT_LIMITS.children} options and the flow ${BOT_LIMITS.nodes} steps at most`)
    change(next)
    onSelect(id)
  }
  return (
    <div className="cset-body" style={{ padding: 0 }}>
      <div className="cset-grid">
        <label>Type
          <select value={node.kind} disabled={locked} onChange={event => set({ kind: event.target.value as BotKind })}>{KINDS.map(kind => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}</select>
        </label>
        <label>Name (shown as an option)<input value={node.title} onChange={event => set({ title: event.target.value })} /><Counter value={node.title} max={BOT_LIMITS.rowTitle} /></label>
        {canHaveChildren && <label>Option detail<input value={node.description ?? ''} onChange={event => set({ description: event.target.value || undefined })} /><Counter value={node.description} max={BOT_LIMITS.description} /></label>}
      </div>
      <label className="cset-field" style={{ maxWidth: 'none' }}>Message
        <textarea rows={4} value={node.text} onChange={event => set({ text: event.target.value })} />
        <Counter value={node.text} max={interactive ? BOT_LIMITS.interactiveText : BOT_LIMITS.plainText} />
      </label>
      {(node.kind === 'menu' || node.kind === 'ai' || node.kind === 'optin') && (
        <div className="cset-grid">
          <label>Heading<input value={node.header ?? ''} onChange={event => set({ header: event.target.value || undefined })} /><Counter value={node.header} max={BOT_LIMITS.header} /></label>
          {node.kind !== 'optin' && <label>List button text<input value={node.buttonLabel ?? ''} placeholder="Choose" onChange={event => set({ buttonLabel: event.target.value || undefined })} /><Counter value={node.buttonLabel} max={BOT_LIMITS.buttonTitle} /></label>}
        </div>
      )}
      {node.kind === 'link' && (
        <div className="cset-grid">
          <label>Link<input value={node.link?.url ?? ''} placeholder="https://" onChange={event => set({ link: { url: event.target.value, preview: node.link?.preview ?? true } })} /></label>
          <label className="hr-check"><input type="checkbox" checked={node.link?.preview ?? true} onChange={event => set({ link: { url: node.link?.url ?? '', preview: event.target.checked } })} />Show a link preview</label>
        </div>
      )}
      {node.kind === 'media' && <MediaEditor node={node} notify={notify} onChange={media => set({ media: media.length ? media : undefined })} />}
      {booking && (
        <div className="cset-grid">
          <label>Booking label<input value={booking.label} onChange={event => setBooking({ label: event.target.value })} /></label>
          <label>Length (minutes)<input type="number" min={5} max={240} value={Number.isFinite(booking.durationMin) ? booking.durationMin : ''} onChange={event => setBooking({ durationMin: num(event.target.value) })} /></label>
          <label>Who takes it
            <select value={booking.route.mode} onChange={event => setRoute({ mode: event.target.value as BotRouteMode })}>{(Object.keys(ROUTE_LABELS) as BotRouteMode[]).map(mode => <option key={mode} value={mode}>{ROUTE_LABELS[mode]}</option>)}</select>
          </label>
          {booking.route.mode === 'role' && <label>Role<select value={booking.route.role} onChange={event => setRoute({ role: event.target.value })}><option value="">Choose a role</option>{roles.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}</select></label>}
          {booking.route.mode === 'people' && <fieldset className="cset-roles"><legend>People (rotating)</legend>
            {[...new Set([...people.map(person => person.name), ...booking.route.people])].map(name => (
              <label className="hr-check" key={name}><input type="checkbox" checked={booking.route.people.includes(name)} onChange={event => setRoute({ people: event.target.checked ? [...booking.route.people, name] : booking.route.people.filter(item => item !== name) })} />{name}</label>
            ))}
          </fieldset>}
        </div>
      )}
      {(node.kind === 'message' || node.kind === 'media' || node.kind === 'link') && (
        <label className="cset-field">After this, continue with
          <select value={node.next ?? ''} onChange={event => set({ next: event.target.value || undefined })}><option value="">Nothing</option>{Object.values(bot.nodes).filter(other => other.id !== node.id).map(other => <option key={other.id} value={other.id}>{other.title}</option>)}</select>
        </label>
      )}
      {canHaveChildren && (
        <div className="cset-list">
          <h3>Options ({children.length}/{BOT_LIMITS.children})</h3>
          {children.length === 0 && <EmptyState message="No options yet. Add a step below." />}
          {children.map((id, index) => (
            <div className="cset-row" key={id}>
              <button type="button" className="btn" onClick={() => onSelect(id)}>{bot.nodes[id]?.title ?? id}</button>
              <span className="cset-move">
                <button type="button" className="btn" aria-label={`Move ${bot.nodes[id]?.title ?? id} up`} disabled={index === 0} onClick={() => change(moveChild(bot, node.id, index, -1))}>↑</button>
                <button type="button" className="btn" aria-label={`Move ${bot.nodes[id]?.title ?? id} down`} disabled={index === children.length - 1} onClick={() => change(moveChild(bot, node.id, index, 1))}>↓</button>
              </span>
              <button type="button" className="btn" onClick={() => change(unlinkChild(bot, node.id, id))}>Unlink</button>
            </div>
          ))}
          <div className="cset-row">
            <select aria-label="New step type" value={addKind} onChange={event => setAddKind(event.target.value as BotKind)}>{ADD_KINDS.map(kind => <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>)}</select>
            <button type="button" className="btn" onClick={addChild}>Add new step</button>
            <select aria-label="Existing step" value={linkId} onChange={event => setLinkId(event.target.value)}><option value="">Link an existing step…</option>{others.map(other => <option key={other.id} value={other.id}>{other.title}</option>)}</select>
            <button type="button" className="btn" disabled={!linkId} onClick={() => { const next = linkChild(bot, node.id, linkId); if (next === bot) notify(`A menu can have ${BOT_LIMITS.children} options at most`); else change(next); setLinkId('') }}>Link</button>
          </div>
        </div>
      )}
      {!locked && <div><button type="button" className="btn" onClick={() => askRemove(node.id)}>Remove this step</button></div>}
      {locked && <small className="hr-muted">{isRoot ? 'This is the first step and cannot be removed.' : 'This is the opt-in question and cannot be removed.'}</small>}
    </div>
  )
}

export function WhatsAppBotSection({ settings, save, notify, roles, people = [], isAdmin = false }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.waBot)
  const [selected, setSelected] = useState(draft.rootId)
  const [removing, setRemoving] = useState('')
  const readOnly = !isAdmin
  const set = (changes: Partial<WaBotSettings>) => setDraft({ ...draft, ...changes })
  const node = draft.nodes[selected] ?? draft.nodes[draft.rootId]
  const errors = [...botProblems(draft), ...orphanIds(draft).map(id => `"${draft.nodes[id]?.title ?? id}" is not linked from any step and will be removed on save`)]
  const commit = () => {
    if (readOnly) return
    const { bot, warnings } = sanitizeBotWithWarnings(draft)
    save(current => ({ ...current, waBot: bot }))
    notify(warnings.length ? `Saved. ${warnings[0]}` : 'Saved')
  }
  const hours = draft.businessHours
  const slots = draft.callSlots
  return (
    <SectionFrame title="WhatsApp bot" hint={readOnly ? 'Read only. Only admins can change the bot.' : 'The menu customers see when they message the WhatsApp number.'} dirty={dirty && !readOnly} errors={errors} onSave={commit} onReset={() => { if (!readOnly) { setDraft(DEFAULT_WA_BOT); setSelected(DEFAULT_WA_BOT.rootId) } }}>
      {removing && <ConfirmDialog title="Remove this step?" body={`"${draft.nodes[removing]?.title ?? removing}" and every link to it will be removed. Steps only reachable through it are dropped on save.`} confirmLabel="Remove step" destructive onConfirm={() => { setDraft(removeNode(draft, removing)); setSelected(draft.rootId); setRemoving('') }} onCancel={() => setRemoving('')} />}
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
        <div className="cset-grid">
          <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} />Bot is on</label>
          <label>Test numbers (only these get the bot while it is being tried; leave empty for everyone)
            <textarea rows={2} aria-label="Test numbers" value={draft.testNumbers.join(', ')} onChange={event => set({ testNumbers: parseList(event.target.value).slice(0, 20) })} />
          </label>
        </div>
        <div>
          <h3>Flow</h3>
          <div className="wabot-flow">
            <div className="wabot-tree" role="navigation" aria-label="Bot steps"><Tree bot={draft} id={draft.rootId} depth={0} selected={node?.id ?? ''} onSelect={setSelected} seen={new Set()} /></div>
            <div>{node ? <NodeEditor key={node.id} bot={draft} node={node} change={setDraft} people={people} roles={roles} notify={notify} onSelect={setSelected} askRemove={setRemoving} /> : <EmptyState message="Pick a step on the left." />}</div>
            {node && <Phone node={node} bot={draft} />}
          </div>
        </div>
        <div>
          <h3>Answers and fallbacks</h3>
          <div className="cset-grid">
            <label>Words that restart the menu<input aria-label="Restart words" value={draft.restartKeywords.join(', ')} onChange={event => set({ restartKeywords: upperList(event.target.value).slice(0, 20) })} /></label>
            <label>Wrong answers before a person takes over<input type="number" min={1} max={10} value={Number.isFinite(draft.maxInvalid) ? draft.maxInvalid : ''} onChange={event => set({ maxInvalid: num(event.target.value) })} /></label>
            <label>Conversation stays open (hours)<input type="number" min={1} max={168} value={Number.isFinite(draft.sessionTtlHours) ? draft.sessionTtlHours : ''} onChange={event => set({ sessionTtlHours: num(event.target.value) })} /></label>
          </div>
          <label className="cset-field" style={{ maxWidth: 'none' }}>When the answer is not understood<textarea rows={2} value={draft.fallbackText} onChange={event => set({ fallbackText: event.target.value })} /></label>
        </div>
        <div>
          <h3>Business hours (IST)</h3>
          <div className="cset-grid">
            {WEEKDAYS.map((day, index) => <label className="hr-check" key={day}><input type="checkbox" checked={hours.days.includes(index)} onChange={event => set({ businessHours: { ...hours, days: event.target.checked ? [...hours.days, index].sort() : hours.days.filter(item => item !== index) } })} />{day}</label>)}
            <label>From<input type="time" value={hours.start} onChange={event => set({ businessHours: { ...hours, start: event.target.value } })} /></label>
            <label>Until<input type="time" value={hours.end} onChange={event => set({ businessHours: { ...hours, end: event.target.value } })} /></label>
          </div>
          <label className="cset-field" style={{ maxWidth: 'none' }}>Reply outside business hours<textarea rows={2} value={draft.offHoursText} onChange={event => set({ offHoursText: event.target.value })} /></label>
        </div>
        <div>
          <h3>Hand-over to a person</h3>
          <div className="cset-grid">
            <label>Words that ask for a person<input aria-label="Hand-over words" value={draft.handover.keywords.join(', ')} onChange={event => set({ handover: { ...draft.handover, keywords: upperList(event.target.value).slice(0, 20) } })} /></label>
            <label>Bot stays quiet for (hours)<input type="number" min={1} max={72} value={Number.isFinite(draft.handover.pauseHours) ? draft.handover.pauseHours : ''} onChange={event => set({ handover: { ...draft.handover, pauseHours: num(event.target.value) } })} /></label>
            <label>Tell<select value={draft.handover.notify} onChange={event => set({ handover: { ...draft.handover, notify: event.target.value === 'owner_admins' ? 'owner_admins' : 'owner' } })}><option value="owner">The lead owner</option><option value="owner_admins">Owner and admins</option></select></label>
          </div>
          <label className="cset-field" style={{ maxWidth: 'none' }}>Reply when handing over<textarea rows={2} value={draft.handover.replyText} onChange={event => set({ handover: { ...draft.handover, replyText: event.target.value } })} /></label>
        </div>
        <div>
          <h3>Marketing opt-in replies</h3>
          <div className="cset-grid">
            <label>If they say yes<input value={draft.optIn.yesReply} onChange={event => set({ optIn: { ...draft.optIn, yesReply: event.target.value } })} /></label>
            <label>If they say no<input value={draft.optIn.noReply} onChange={event => set({ optIn: { ...draft.optIn, noReply: event.target.value } })} /></label>
          </div>
        </div>
        <div>
          <h3>Call booking slots</h3>
          <div className="cset-grid">
            <label className="hr-check"><input type="checkbox" checked={slots.enabled} onChange={event => set({ callSlots: { ...slots, enabled: event.target.checked } })} />Offer call slots</label>
            {WEEKDAYS.map((day, index) => <label className="hr-check" key={day}><input type="checkbox" checked={slots.days.includes(index)} onChange={event => set({ callSlots: { ...slots, days: event.target.checked ? [...slots.days, index].sort() : slots.days.filter(item => item !== index) } })} />{day}</label>)}
            <label>Times (24 hour, comma separated)<input aria-label="Call slot times" value={slots.times.join(', ')} onChange={event => set({ callSlots: { ...slots, times: parseList(event.target.value).slice(0, 48) } })} /></label>
            <label>Days ahead<input type="number" min={1} max={90} value={Number.isFinite(slots.daysAhead) ? slots.daysAhead : ''} onChange={event => set({ callSlots: { ...slots, daysAhead: num(event.target.value) } })} /></label>
            <label>Earliest (hours from now)<input type="number" min={0} max={72} value={Number.isFinite(slots.minLeadHours) ? slots.minLeadHours : ''} onChange={event => set({ callSlots: { ...slots, minLeadHours: num(event.target.value) } })} /></label>
          </div>
          <label className="cset-field" style={{ maxWidth: 'none' }}>Website booking link (optional)<input value={draft.websiteBookingUrl} placeholder="https://" onChange={event => set({ websiteBookingUrl: event.target.value })} /></label>
        </div>
      </fieldset>
    </SectionFrame>
  )
}
