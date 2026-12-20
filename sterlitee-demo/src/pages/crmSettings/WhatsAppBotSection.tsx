import { useMemo, useRef, useState } from 'react'
import { ExternalLink, FileText, Image as ImageIcon, List, Reply } from 'lucide-react'
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage'
import { storage } from '../../firebase'
import { BOT_LIMITS, renderNode, sanitizeBotWithWarnings, DEFAULT_WA_BOT, type BotKind, type BotSpec, type BotMediaItem, type BotNode, type BotRouteMode, type WaBotSettings } from '../../../functions/src/waBotLib'
import { ConfirmDialog } from '../../ui/Dialog'
import { EmptyState } from '../../ui'
import { Field } from '../../ui/Field'
import { Select } from '../../ui/Select'
import { SectionFrame, useDraft, type SectionProps } from './section'
import { addChildNode, botProblems, KIND_LABELS, linkChild, mediaPath, mediaTypeOf, moveChild, newNodeId, orphanIds, removeNode, ROUTE_LABELS, setNode, unlinkChild, upperList, validateMediaFile, WEEKDAYS, parseList } from './waBotEditor'

const BANDS: { id: 'hot' | 'warm' | 'cold'; label: string }[] = [{ id: 'hot', label: 'Hot leads' }, { id: 'warm', label: 'Warm leads' }, { id: 'cold', label: 'Cold leads' }]
const KINDS = Object.keys(KIND_LABELS) as BotKind[]
const ADD_KINDS = KINDS.filter(kind => kind !== 'optin')
const num = (value: string) => (value === '' ? NaN : Math.round(Number(value)))
const Counter = ({ value, max }: { value: string | undefined; max: number }) => {
  const length = (value ?? '').length
  return <small className={length > max ? 'cset-error' : 'hr-muted'} style={{ textAlign: 'left' }}>{length}/{max}</small>
}

// Keeps what is typed ("12.", "-") as text, and turns it into a number once it is complete or the field loses focus.
function CoordInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(Number.isFinite(value) ? String(value) : '')
  const [last, setLast] = useState(value)
  if (value !== last && !(Number.isNaN(value) && Number.isNaN(last))) {
    setLast(value)
    if (Number(text) !== value) setText(Number.isFinite(value) ? String(value) : '')
  }
  const commit = (next: number) => { setLast(next); onChange(next) }
  return (
    <input inputMode="decimal" value={text}
      onChange={event => { const raw = event.target.value; setText(raw); const number = Number(raw); if (raw.trim() !== '' && Number.isFinite(number) && !/[.-]$/.test(raw)) commit(number) }}
      onBlur={() => commit(text.trim() === '' ? NaN : Number(text))} />
  )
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
      {!again && [...(node.children ?? []), ...(node.next ? [node.next] : []), ...(node.branch ? [node.branch.yes, node.branch.no] : [])].map(child => <Tree key={child} bot={bot} id={child} depth={depth + 1} selected={selected} onSelect={onSelect} seen={nextSeen} />)}
    </>
  )
}

function Bubble({ spec, footer, section }: { spec: BotSpec; footer: string; section: string }) {
  const [open, setOpen] = useState(false)
  if (spec.kind === 'text') return <div className="wabot-bubble"><p>{spec.body}</p></div>
  if (spec.kind === 'media') {
    return (
      <div className="wabot-bubble">
        <div className="wabot-card">{spec.media.type === 'document' ? <FileText size={18} /> : <ImageIcon size={18} />}<span>{spec.media.filename ?? spec.media.type}</span></div>
        {spec.media.caption && <p>{spec.media.caption}</p>}
      </div>
    )
  }
  const { interactive } = spec
  const line = interactive.footer ?? footer
  return (
    <div className="wabot-bubble">
      {interactive.header && <b>{interactive.header}</b>}
      <p>{interactive.body}</p>
      {line && <small className="wabot-foot">{line}</small>}
      {interactive.type === 'button' && <div className="wabot-btns">{interactive.buttons.map(button => <span className="wabot-btn" key={button.id}><Reply size={14} />{button.title}</span>)}</div>}
      {interactive.type === 'cta_url' && <div className="wabot-btns"><span className="wabot-btn"><ExternalLink size={14} />{interactive.cta.label}</span></div>}
      {interactive.type === 'list' && <>
        <div className="wabot-btns"><button type="button" className="wabot-btn" aria-expanded={open} onClick={() => setOpen(!open)}><List size={14} />{interactive.button}</button></div>
        {open && <div className="wabot-sheet" role="group" aria-label="Options">
          <b>{interactive.section ?? section}</b>
          {interactive.rows.map(row => <div className="wabot-row" key={row.id}><span>{row.title}</span>{row.description && <small>{row.description}</small>}</div>)}
        </div>}
      </>}
    </div>
  )
}

function Phone({ node, bot }: { node: BotNode; bot: WaBotSettings }) {
  // A booking link's address is completed with the lead's token when it is sent; the preview shows the page it will open.
  const specs = useMemo(() => {
    const book = (step: BotNode): BotNode => (step.link?.booking && !step.link.url ? { ...step, link: { ...step.link, url: bot.websiteBookingUrl || 'https://example.com/book' } } : step)
    return renderNode(book(node), Object.fromEntries(Object.entries(bot.nodes).map(([id, step]) => [id, book(step)])))
  }, [node, bot])
  return (
    <div className="wabot-phone" aria-label="Phone preview">
      <div className="wabot-bar"><b>Sterlitee Regal Park</b><small>Business account</small></div>
      <div className="wabot-chat">
        {specs.length === 0 && <p className="hr-muted">Nothing is sent for this step yet.</p>}
        {specs.map((spec, index) => <Bubble key={index} spec={spec} footer={bot.brand.footer} section={node.section ?? node.title} />)}
      </div>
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
  const setLink = (changes: Partial<NonNullable<BotNode['link']>>) => set({ link: { url: node.link?.url ?? '', preview: node.link?.preview ?? true, ...node.link, ...changes } })
  const stepChoices = [{ value: '', label: 'Choose a step' }, ...Object.values(bot.nodes).filter(other => other.id !== node.id).map(other => ({ value: other.id, label: other.title }))]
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
          {node.kind !== 'optin' && <label>List section title<input value={node.section ?? ''} onChange={event => set({ section: event.target.value || undefined })} /><Counter value={node.section} max={BOT_LIMITS.rowTitle} /></label>}
          {node.kind !== 'optin' && <label>List button text<input value={node.buttonLabel ?? ''} placeholder="Choose" onChange={event => set({ buttonLabel: event.target.value || undefined })} /><Counter value={node.buttonLabel} max={BOT_LIMITS.buttonTitle} /></label>}
        </div>
      )}
      {node.kind === 'link' && (
        <div className="cset-grid">
          <Field label="Button text" hint="Shows the link as a button instead of plain text. Leave empty for a plain link."><input value={node.link?.cta ?? ''} onChange={event => setLink({ cta: event.target.value || undefined })} /></Field>
          <Counter value={node.link?.cta} max={BOT_LIMITS.buttonTitle} />
          <label className="hr-check"><input type="checkbox" checked={node.link?.booking === true} onChange={event => setLink({ booking: event.target.checked || undefined })} />Use the booking page</label>
          {node.link?.booking
            ? <small className="hr-muted">The booking page link comes from "Website booking link" below, with this lead's token added.</small>
            : <Field label="Link"><input value={node.link?.url ?? ''} placeholder="https://" onChange={event => setLink({ url: event.target.value })} /></Field>}
          <label className="hr-check"><input type="checkbox" checked={node.link?.preview ?? true} onChange={event => setLink({ preview: event.target.checked })} />Show a link preview</label>
        </div>
      )}
      {node.kind === 'qualify' && (
        <div className="cset-grid">
          <Select label="Qualified leads go to" value={node.branch?.yes ?? ''} options={stepChoices} onChange={value => set({ branch: { yes: value, no: node.branch?.no ?? '' } })} />
          <Select label="Other leads go to" value={node.branch?.no ?? ''} options={stepChoices} onChange={value => set({ branch: { yes: node.branch?.yes ?? '', no: value } })} />
          <small className="hr-muted">Who counts as qualified is set under "Who counts as qualified" below.</small>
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
  const setBrand = (changes: Partial<WaBotSettings['brand']>) => set({ brand: { ...draft.brand, ...changes } })
  const setCentre = (changes: Partial<WaBotSettings['brand']['centre']>) => setBrand({ centre: { ...draft.brand.centre, ...changes } })
  const node = draft.nodes[selected] ?? draft.nodes[draft.rootId]
  const errors = botProblems(draft)
  const orphans = orphanIds(draft).map(id => draft.nodes[id]?.title ?? id)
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
      {orphans.length > 0 && <p className="hr-muted" role="status">Not linked from any step, so removed on save: {orphans.join(', ')}.</p>}
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
        <div className="cset-grid">
          <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} />Bot is on</label>
          <label>Test numbers (only these get the bot while it is being tried; leave empty for everyone)
            <textarea rows={2} aria-label="Test numbers" value={draft.testNumbers.join(', ')} onChange={event => set({ testNumbers: parseList(event.target.value).slice(0, 20) })} />
          </label>
        </div>
      </fieldset>
        <div>
          <h3>Flow</h3>
          <div className="wabot-flow">
            <div className="wabot-tree" role="navigation" aria-label="Bot steps"><Tree bot={draft} id={draft.rootId} depth={0} selected={node?.id ?? ''} onSelect={setSelected} seen={new Set()} /></div>
            <div>{node ? <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}><NodeEditor key={node.id} bot={draft} node={node} change={setDraft} people={people} roles={roles} notify={notify} onSelect={setSelected} askRemove={setRemoving} /></fieldset> : <EmptyState message="Pick a step on the left." />}</div>
            {node && <Phone node={node} bot={draft} />}
          </div>
        </div>
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
        <div>
          <h3>Brand</h3>
          <div className="cset-grid">
            <Field label={`Footer line on every menu (${draft.brand.footer.length}/${BOT_LIMITS.header})`} hint="For example the K-RERA number."><input value={draft.brand.footer} onChange={event => setBrand({ footer: event.target.value })} /></Field>
            <Field label="Experience centre name"><input value={draft.brand.centre.name} onChange={event => setCentre({ name: event.target.value })} /></Field>
            <Field label="Address"><input value={draft.brand.centre.address} onChange={event => setCentre({ address: event.target.value })} /></Field>
            <Field label="Latitude"><CoordInput value={draft.brand.centre.latitude} onChange={latitude => setCentre({ latitude })} /></Field>
            <Field label="Longitude"><CoordInput value={draft.brand.centre.longitude} onChange={longitude => setCentre({ longitude })} /></Field>
          </div>
        </div>
        <div>
          <h3>Who counts as qualified</h3>
          <div className="cset-grid">
            {BANDS.map(band => <label className="hr-check" key={band.id}><input type="checkbox" checked={draft.qualify.bands.includes(band.id)} onChange={event => set({ qualify: { ...draft.qualify, bands: event.target.checked ? [...draft.qualify.bands, band.id] : draft.qualify.bands.filter(item => item !== band.id) } })} />{band.label}</label>)}
            <label className="hr-check"><input type="checkbox" checked={draft.qualify.visitDone} onChange={event => set({ qualify: { ...draft.qualify, visitDone: event.target.checked } })} />Has a completed site visit</label>
          </div>
          <small className="hr-muted">A lead who asks for senior leadership goes to the "yes" step when its score band is ticked here, or when it has a completed visit.</small>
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
