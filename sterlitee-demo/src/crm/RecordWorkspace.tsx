import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useCrmSettings } from './crmSettings'
import { Info, Mail, MessageCircle, Mic, Pencil, Phone, RefreshCw, Square, StickyNote, Trash2, Video } from 'lucide-react'
import { fmtDT, fmtRelative, toInputDateTime } from '../data/util'
import { initials } from '../ui'
import { Dialog } from '../ui/Dialog'
import { Banner } from '../ui/Banner'
import { Button, IconButton } from '../ui/Button'
import { Segmented } from '../ui/Segmented'
import { createActivity, listActivities, isRepeatCallStart, MAX_ACTIVITY_BODY, removeActivity, updateActivity, type ActivityKind, type ActivityMeta, type LeadActivity } from '../auth/leadActivities'
import { CrmContext, useCrm } from './context'
import { MergeLeadsDialog } from './MergeLeadsDialog'
import { canHearRecordings, canUseMcube, mcubeCallSummary, readMcubeCall, startMcubeCall } from './mcube'
import { RecordStatusChip } from './RecordStatus'
import { AUDIO_ACCEPT, audioTypeOf, recordingPath, uploadRecording, validateRecordingFile } from './recordings'
import { useRecordControls, type RecordConfig } from './recordConfig'
import { renderTemplate, type TemplateChannel } from './templates'
import { logReveal, maskName, maskPhone, ownNumbers, usePhoneMasked } from './mask'
import { SkeletonRows } from '../ui'

type Row = Record<string, any>
type Tab = 'note' | 'call' | 'meeting' | 'recording'
type LoadState = 'loading' | 'ready' | 'unavailable' | 'error'
type Entry = { id: string; at: string; kind: ActivityKind; authorName: string; authorEmail: string; body: string; meta: ActivityMeta | null; editedAt: string | null; voidedBy?: string }

export type RecordActivityController = ReturnType<typeof useRecordActivity>

const POLL_MS = 10000
// The server refuses a second call within 30 s, so the button stays off at least that long after a click.
const CALL_COOLDOWN_MS = 30000
const UNDO_MS = 7000
const MEETING_TYPES = ['Google Meet', 'On-site meeting', 'Site visit', 'Office meeting', 'Other']
const TABS: { id: Tab; label: string }[] = [{ id: 'note', label: 'Note' }, { id: 'call', label: 'Call log' }, { id: 'meeting', label: 'Meeting' }, { id: 'recording', label: 'Recording' }]
const KIND_ICONS: Record<ActivityKind, typeof Info> = { note: StickyNote, call: Phone, whatsapp: MessageCircle, email: Mail, status: RefreshCw, recording: Mic, meeting: Video, system: Info }
const AVATAR_COUNT = 8
const KIND_LABELS: Record<ActivityKind, string> = { note: 'Note', call: 'Call', whatsapp: 'WhatsApp', email: 'Email', status: 'Status', recording: 'Recording', meeting: 'Meeting', system: 'System' }

export function telNumber(phone: string): string {
  const trimmed = phone.trim()
  const digits = trimmed.replace(/\D/g, '')
  if (!digits) return ''
  if (trimmed.startsWith('+')) return '+' + digits
  return digits.length === 10 ? '+91' + digits : digits
}

const whatsappNumber = (phone: string) => telNumber(phone).replace(/\D/g, '')

export function useRecordActivity(record: Row, config: RecordConfig) {
  const crm = useCrm()
  const { canWrite } = useRecordControls(config)
  const { notify } = crm
  const leadId = String(record.id)
  const [items, setItems] = useState<LeadActivity[]>([])
  const [state, setState] = useState<LoadState>('loading')
  const [error, setError] = useState('')
  const [tab, setTab] = useState<Tab>('note')
  const [compose, setCompose] = useState<TemplateChannel | null>(null)
  const composerRef = useRef<HTMLDivElement>(null)
  const alive = useRef(true)
  const pendingRemoval = useRef(new Set<string>())
  const undoTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const removed = useRef(new Set<string>())

  const reload = useCallback(async () => {
    // A just-deleted note stays hidden through the poll that was already in flight when the delete committed.
    const tombstones = new Set(removed.current)
    const result = await listActivities(leadId)
    if (!alive.current) return
    if (result.ok) {
      setItems(result.data.filter(entry => !pendingRemoval.current.has(entry.id) && (entry.voided_by || !removed.current.has(entry.id))))
      tombstones.forEach(id => removed.current.delete(id))
      setState('ready')
      setError('')
    } else {
      setState(result.unavailable ? 'unavailable' : 'error')
      setError(result.error)
    }
  }, [leadId])

  useEffect(() => {
    alive.current = true
    void reload()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void reload() }, POLL_MS)
    const onFocus = () => void reload()
    window.addEventListener('focus', onFocus)
    return () => {
      alive.current = false
      clearInterval(timer)
      window.removeEventListener('focus', onFocus)
    }
  }, [reload])

  const log = useCallback(async (kind: ActivityKind, body: string, meta?: ActivityMeta): Promise<boolean> => {
    const result = await createActivity({ leadId, kind, body, authorEmail: crm.user.email, authorName: crm.user.name, meta })
    if (!result.ok) {
      notify(`Couldn't save to the timeline: ${result.error}`)
      return false
    }
    if (alive.current) setItems(previous => [result.data, ...previous.filter(item => item.id !== result.data.id)])
    return true
  }, [leadId, crm.user.email, crm.user.name, notify])

  const edit = useCallback(async (id: string, body: string): Promise<boolean> => {
    const result = await updateActivity(id, body)
    if (!result.ok) {
      notify(`Couldn't update the note: ${result.error}`)
      return false
    }
    if (alive.current) setItems(previous => previous.map(item => (item.id === id ? result.data : item)))
    return true
  }, [notify])

  // Deleting a note is reversible: it leaves the list now and is marked removed after UNDO_MS unless Undo is tapped.
  const remove = useCallback((id: string) => {
    const item = items.find(entry => entry.id === id)
    if (!item) return
    clearTimeout(undoTimers.current.get(id))
    pendingRemoval.current.add(id)
    setItems(previous => previous.filter(entry => entry.id !== id))
    const reinstate = () => { pendingRemoval.current.delete(id); if (alive.current) setItems(previous => (previous.some(entry => entry.id === id) ? previous : [item, ...previous])) }
    let started = false
    const restore = () => {
      if (started) return
      clearTimeout(undoTimers.current.get(id))
      undoTimers.current.delete(id)
      reinstate()
    }
    notify('Note deleted', { label: 'Undo', run: restore, ms: UNDO_MS })
    undoTimers.current.set(id, setTimeout(() => {
      undoTimers.current.delete(id)
      started = true
      void removeActivity(id).then(result => {
        pendingRemoval.current.delete(id)
        if (result.ok) {
          removed.current.add(id)
          if (alive.current) void reload()
        } else { reinstate(); notify(`Couldn't delete the note: ${result.error}`) }
      })
    }, UNDO_MS))
  }, [items, notify, reload])

  const openTab = (next: Tab) => {
    setTab(next)
    composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  return { config, canWrite, items, state, error, tab, setTab: openTab, compose, setCompose, composerRef, reload, log, edit, remove }
}

export type StartCall = ((event?: { preventDefault: () => void }) => void) & { mcube?: boolean; calling?: boolean }

// With MCube on and an agent number for this user the server rings their phone and writes the call record; otherwise it is the plain tel: link.
export function useStartCall(record: Row, ctl: RecordActivityController): StartCall {
  const tel = telNumber(String(record.phone ?? '').trim())
  const lastStart = useRef(0)
  const { telephony } = useCrmSettings()
  const crm = useContext(CrmContext)
  const masked = usePhoneMasked()
  const [calling, setCalling] = useState(false)
  const mcube = crm !== null && canUseMcube(telephony, crm.user.email)
  const startCall = (event?: { preventDefault: () => void }) => {
    if (mcube && crm) {
      event?.preventDefault()
      if (calling) return
      setCalling(true)
      const clickedAt = Date.now()
      void startMcubeCall(String(record.id)).then(result => {
        crm.notify(result.ok ? `MCube is calling your phone \u2014 pick up to connect to ${maskName(masked, record.name ?? 'the lead')}` : result.error)
      }).finally(() => { setTimeout(() => setCalling(false), Math.max(0, CALL_COOLDOWN_MS - (Date.now() - clickedAt))) })
      ctl.setTab('call')
      return
    }
    const now = Date.now()
    if (!isRepeatCallStart(lastStart.current, now)) { lastStart.current = now; void ctl.log('call', 'Call started', { phone: tel, event: 'started' }) }
    ctl.setTab('call')
  }
  return Object.assign(startCall, { mcube, calling })
}

export function PhoneLink({ record, ctl, startCall, revealed = false }: { record: Row; ctl: RecordActivityController; startCall: StartCall; revealed?: boolean }) {
  const masked = usePhoneMasked() && !revealed
  const phone = String(record.phone ?? '').trim()
  const tel = telNumber(phone)
  if (!phone) return null
  const shown = masked ? maskPhone(phone) : phone
  if (!tel || !ctl.canWrite) return <span className="lead-tel">{shown}</span>
  if (startCall.mcube) return <Button variant="link" disabled={startCall.calling} onClick={startCall} icon={<Phone size={14} />}>{startCall.calling ? 'Calling\u2026' : shown}</Button>
  // A tel: link would carry the hidden number, so a masked role gets a button that opens it on click.
  if (masked) return <Button variant="link" onClick={() => { startCall(); window.location.href = 'tel:' + tel }} icon={<Phone size={14} />}>{shown}</Button>
  return <a className="lead-tel" href={'tel:' + tel} onClick={startCall}><Phone size={14} />{shown}</a>
}

export function MergeAction({ record, leads, onClose }: { record: Row; leads: Row[]; onClose: () => void }) {
  const crm = useContext(CrmContext)
  if (!crm) return null
  return <MergeLeadsDialog primary={record} leads={leads} notify={crm.notify} onClose={onClose} onMerged={onClose} />
}

export function CommButtons({ record, ctl, onCall, onMerge }: { record: Row; ctl: RecordActivityController; onCall?: StartCall; onMerge?: () => void }) {
  const noun = ctl.config.singular.toLowerCase()
  const masked = usePhoneMasked()
  const phone = String(record.phone ?? '').trim()
  const shown = masked ? maskPhone(phone) : phone
  const email = String(record.email ?? '').trim()
  const tel = telNumber(phone)
  const ownStart = useStartCall(record, ctl)
  const startCall: StartCall = onCall ?? ownStart
  const blocked = !ctl.canWrite ? `You have view-only access to ${ctl.config.plural.toLowerCase()}` : ''
  const callReason = blocked || (tel ? '' : `No phone number on this ${noun}`)
  const whatsappReason = blocked || (whatsappNumber(phone) ? '' : `No phone number on this ${noun}`)
  const emailReason = blocked || (email ? '' : `No email address on this ${noun}`)
  return (
    <div className="comm">
      {callReason ? <Button disabled title={callReason} icon={<Phone size={14} />}>Call</Button> : startCall.mcube ? <Button disabled={startCall.calling} title={'Call ' + shown + ' from your MCube number'} onClick={startCall} icon={<Phone size={14} />}>{startCall.calling ? 'Calling\u2026' : 'Call'}</Button> : masked ? <Button title={'Call ' + shown} onClick={() => { startCall(); window.location.href = 'tel:' + tel }} icon={<Phone size={14} />}>Call</Button> : <a className="btn" href={'tel:' + tel} title={'Call ' + shown} onClick={startCall}><Phone size={14} />Call</a>}
      <Button disabled={Boolean(whatsappReason)} title={whatsappReason || 'Send a WhatsApp message'} onClick={() => ctl.setCompose('whatsapp')} icon={<MessageCircle size={14} />}>WhatsApp</Button>
      <Button className="comm-email" disabled={Boolean(emailReason)} title={emailReason || 'Send an email'} onClick={() => ctl.setCompose('email')} icon={<Mail size={14} />}>Email</Button>
      {onMerge && <Button className="comm-merge" onClick={onMerge}>Merge with another lead</Button>}
    </div>
  )
}

export function ComposeModal({ record: stored, ctl }: { record: Row; ctl: RecordActivityController }) {
  const { templates, visits } = useCrm()
  const channel = ctl.compose
  const { lists } = useCrmSettings()
  const context = useMemo(() => ctl.config.templateContext(stored, visits, Object.fromEntries(lists.budgetRanges.map(item => [item.id, item.label]))), [ctl.config, stored, visits, lists.budgetRanges])
  const options = templates.filter(template => template.channel === channel)
  const first = options[0]
  const [templateId, setTemplateId] = useState(first?.id ?? '')
  const [subject, setSubject] = useState(first?.subject ? renderTemplate(first.subject, context) : '')
  const [text, setText] = useState(first ? renderTemplate(first.body, context) : '')
  const [error, setError] = useState('')
  const masked = usePhoneMasked()
  // For the title only: the message is written and sent from the stored record.
  const record = { ...stored, [ctl.config.titleKey]: maskName(masked, stored[ctl.config.titleKey]) }
  const [unhidden, setUnhidden] = useState(false)
  const own = ownNumbers(masked && !unhidden, record.phone, record.altPhone, record.cpPhone)
  const locked = own.locked(`${subject}\n${text}`)
  if (!channel) return null
  const close = () => ctl.setCompose(null)
  const choose = (id: string) => {
    setTemplateId(id)
    const template = options.find(item => item.id === id)
    if (!template) return
    setText(renderTemplate(template.body, context))
    setSubject(template.subject ? renderTemplate(template.subject, context) : '')
  }
  const template = options.find(item => item.id === templateId)
  const send = () => {
    if (!text.trim()) return setError('Message is empty')
    if (channel === 'email' && !subject.trim()) return setError('Subject is required')
    if (channel === 'whatsapp') {
      window.open(`https://wa.me/${whatsappNumber(String(record.phone ?? ''))}?text=${encodeURIComponent(text)}`, '_blank', 'noopener')
      void ctl.log('whatsapp', text, { template: template?.name, via: 'wa.me' })
    } else {
      void ctl.log('email', `Subject: ${subject.trim()}\n\n${text}`, { subject: subject.trim(), template: template?.name })
      window.location.href = `mailto:${String(record.email).trim()}?subject=${encodeURIComponent(subject.trim())}&body=${encodeURIComponent(text)}`
    }
    close()
  }
  return (
    <Dialog title={`${channel === 'whatsapp' ? 'WhatsApp' : 'Email'} to ${String(record[ctl.config.titleKey])}`} onClose={close} size="wide" dirty={text.trim() !== ''}
      footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" onClick={send}>{channel === 'whatsapp' ? 'Open WhatsApp' : 'Open email app'}</Button></>}>
        <label className="in"><span>Template</span>
          <select value={templateId} onChange={event => choose(event.target.value)}><option value="">No template</option>{options.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        {channel === 'email' && <label className="in"><span>Subject</span><input value={own.hide(subject)} readOnly={locked} maxLength={150} onChange={event => setSubject(own.restore(event.target.value, subject))} /></label>}
        <label className="in"><span>Message</span><textarea rows={9} value={own.hide(text)} readOnly={locked} maxLength={MAX_ACTIVITY_BODY} onChange={event => setText(own.restore(event.target.value, text))} /></label>{locked && <Button size="sm" onClick={() => { setUnhidden(true); logReveal(`${ctl.config.module} ${record.id}`) }}>Reveal</Button>}
        {error && <Banner tone="bad">{error}</Banner>}
    </Dialog>
  )
}

export function RecordingPrompt({ record, ctl }: { record: Row; ctl: RecordActivityController }) {
  const crm = useCrm()
  const label = ctl.config.recordingLabel(record, crm)
  if (!label || !ctl.canWrite || ctl.state !== 'ready') return null
  const lastChange = ctl.items.find(item => item.kind === 'status')
  if (ctl.items.some(item => item.kind === 'recording' && (!lastChange || item.at >= lastChange.at))) return null
  return (
    <div className="note"><span>{label} needs a call recording.</span><Button onClick={() => ctl.setTab('recording')} icon={<Mic size={14} />}>Attach call recording</Button></div>
  )
}

function NoteForm({ ctl }: { ctl: RecordActivityController }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!text.trim()) return
    setBusy(true)
    if (await ctl.log('note', text)) setText('')
    setBusy(false)
  }
  return (
    <>
      <label className="in"><textarea rows={3} maxLength={MAX_ACTIVITY_BODY} value={text} onChange={event => setText(event.target.value)} placeholder="Write an update… e.g. Onboarding done, client wants 3BHK east-facing" /></label>
      <div className="form-actions"><Button variant="primary" disabled={busy || !text.trim()} onClick={save}>Add note</Button></div>
    </>
  )
}

function CallForm({ ctl }: { ctl: RecordActivityController }) {
  const outcomes = useCrmSettings().callOutcomes.filter(item => item.active)
  const [picked, setOutcome] = useState('')
  const outcome = picked || outcomes[0]?.label || ''
  const [minutes, setMinutes] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const duration = Math.min(Math.max(Math.round(Number(minutes) || 0), 0), 600)
    const summary = `Call: ${outcome}${duration ? `, ${duration} min` : ''}`
    setBusy(true)
    if (await ctl.log('call', notes.trim() ? `${summary}\n${notes.trim()}` : summary, { outcome, durationMinutes: duration, notes: notes.trim().slice(0, 1000) })) {
      setMinutes('')
      setNotes('')
    }
    setBusy(false)
  }
  return (
    <>
      <div className="two">
        <label className="in"><span>Outcome</span><select value={outcome} onChange={event => setOutcome(event.target.value)}>{outcomes.map(item => <option key={item.id}>{item.label}</option>)}</select></label>
        <label className="in"><span>Duration (minutes)</span><input type="number" inputMode="numeric" min={0} max={600} value={minutes} onChange={event => setMinutes(event.target.value)} /></label>
      </div>
      <label className="in"><span>Notes</span><textarea rows={3} maxLength={3000} value={notes} onChange={event => setNotes(event.target.value)} /></label>
      <div className="form-actions"><Button variant="primary" disabled={busy} onClick={save}>Log call</Button></div>
    </>
  )
}

function MeetingForm({ ctl }: { ctl: RecordActivityController }) {
  const [type, setType] = useState(MEETING_TYPES[0])
  const [when, setWhen] = useState(() => toInputDateTime(new Date().toISOString()))
  const [minutes, setMinutes] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const date = new Date(when)
    const duration = Math.min(Math.max(Math.round(Number(minutes) || 0), 0), 600)
    const iso = Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString()
    const summary = `Meeting: ${type} on ${fmtDT(iso)}${duration ? `, ${duration} min` : ''}`
    setBusy(true)
    if (await ctl.log('meeting', notes.trim() ? `${summary}\n${notes.trim()}` : summary, { type, when: iso, durationMinutes: duration })) {
      setMinutes('')
      setNotes('')
    }
    setBusy(false)
  }
  return (
    <>
      <div className="two">
        <label className="in"><span>Type</span><select value={type} onChange={event => setType(event.target.value)}>{MEETING_TYPES.map(item => <option key={item}>{item}</option>)}</select></label>
        <label className="in"><span>Date and time</span><input type="datetime-local" value={when} onChange={event => setWhen(event.target.value)} /></label>
      </div>
      <label className="in"><span>Duration (minutes)</span><input type="number" min={0} max={600} value={minutes} onChange={event => setMinutes(event.target.value)} /></label>
      <label className="in"><span>Notes</span><textarea rows={3} maxLength={3000} value={notes} onChange={event => setNotes(event.target.value)} /></label>
      <div className="form-actions"><Button variant="primary" disabled={busy} onClick={save}>Log meeting</Button></div>
    </>
  )
}

type Clip = { blob: Blob; url: string; seconds: number; type: string }

const formatElapsed = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')

function RecordingForm({ record, ctl }: { record: Row; ctl: RecordActivityController }) {
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState('')
  const [recording, setRecording] = useState(false)
  const [elapsed, setElapsed] = useState(0)
  const [clip, setClip] = useState<Clip | null>(null)
  const recorder = useRef<MediaRecorder | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const timer = useRef<ReturnType<typeof setInterval>>()
  const clipUrl = useRef('')
  const supported = typeof MediaRecorder !== 'undefined' && typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)

  useEffect(() => () => {
    clearInterval(timer.current)
    stream.current?.getTracks().forEach(track => track.stop())
    if (clipUrl.current) URL.revokeObjectURL(clipUrl.current)
  }, [])

  const submit = async (blob: Blob, fileName: string, contentType: string, seconds?: number) => {
    setBusy(true)
    setProgress(0)
    setError('')
    const result = await uploadRecording(recordingPath(String(record.id), fileName), blob, contentType, setProgress)
    if (!result.ok) {
      setBusy(false)
      setError(result.error)
      return false
    }
    const saved = await ctl.log('recording', `Call recording: ${fileName}`, { url: result.url, path: result.path, size: blob.size, ...(seconds ? { duration: seconds } : {}), fileName })
    setBusy(false)
    return saved
  }

  const chooseFile = async (file: File | undefined) => {
    if (!file) return
    const problem = validateRecordingFile(file)
    if (problem) return setError(problem)
    await submit(file, file.name, audioTypeOf(file))
  }

  const start = async () => {
    setError('')
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true })
      stream.current = media
      const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(type => MediaRecorder.isTypeSupported(type)) ?? ''
      const instance = mime ? new MediaRecorder(media, { mimeType: mime }) : new MediaRecorder(media)
      const chunks: Blob[] = []
      const startedAt = Date.now()
      instance.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      instance.onstop = () => {
        clearInterval(timer.current)
        media.getTracks().forEach(track => track.stop())
        const type = (instance.mimeType || mime || 'audio/webm').split(';')[0]
        const blob = new Blob(chunks, { type })
        if (clipUrl.current) URL.revokeObjectURL(clipUrl.current)
        clipUrl.current = URL.createObjectURL(blob)
        setClip({ blob, url: clipUrl.current, seconds: Math.max(1, Math.round((Date.now() - startedAt) / 1000)), type })
        setRecording(false)
      }
      recorder.current = instance
      instance.start()
      setClip(null)
      setElapsed(0)
      setRecording(true)
      timer.current = setInterval(() => setElapsed(Math.round((Date.now() - startedAt) / 1000)), 500)
    } catch (caught) {
      stream.current?.getTracks().forEach(track => track.stop())
      const name = caught instanceof DOMException ? caught.name : ''
      setError(name === 'NotAllowedError' || name === 'SecurityError' ? 'Microphone permission was denied. Allow microphone access in the browser and try again.' : name === 'NotFoundError' ? 'No microphone was found on this device.' : 'Recording could not be started in this browser.')
    }
  }

  const stop = () => recorder.current?.state === 'recording' && recorder.current.stop()

  const uploadClip = async () => {
    if (!clip) return
    const extension = clip.type === 'audio/mp4' ? 'm4a' : 'webm'
    const fileName = `recording-${stamp()}.${extension}`
    const problem = validateRecordingFile(new File([clip.blob], fileName, { type: clip.type }))
    if (problem) return setError(problem)
    if (await submit(clip.blob, fileName, clip.type, clip.seconds)) setClip(null)
  }

  return (
    <>
      <label className="in"><span>Upload an audio file (up to 20 MB)</span><input type="file" accept={AUDIO_ACCEPT} disabled={busy || recording} onChange={event => { void chooseFile(event.target.files?.[0]); event.target.value = '' }} /></label>
      <div className="rec">
        {supported ? (recording
          ? <><Button onClick={stop} icon={<Square size={14} />}>Stop</Button><span className="rec-time"><i />{formatElapsed(elapsed)}</span></>
          : <Button disabled={busy} onClick={start} icon={<Mic size={14} />}>{clip ? 'Record again' : 'Start recording'}</Button>) : <small className="muted">Recording in the browser is not supported here. Upload a file instead.</small>}
      </div>
      {clip && !recording && <div className="rec-clip"><audio controls src={clip.url} /><Button variant="primary" disabled={busy} onClick={uploadClip}>Upload recording</Button></div>}
      {busy && <div className="progress" role="status"><progress className="bar wide rec-progress" value={progress} max={100} /><small className="muted">Uploading {progress}%</small></div>}
      {error && <em className="err">{error}</em>}
    </>
  )
}

// MCube call recordings for this lead, newest first.
function McubeRecordings({ ctl }: { ctl: RecordActivityController }) {
  const { telephony } = useCrmSettings()
  const { isAdmin, role } = useCrm()
  const items = useMemo(() => ctl.items.flatMap(item => {
    const call = item.kind === 'call' ? readMcubeCall(item.meta) : null
    return call && call.recordingUrl ? [{ id: item.id, at: item.at, call }] : []
  }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), [ctl.items])
  if (!items.length || !canHearRecordings(telephony, isAdmin || role.id === 'manager')) return null
  return (
    <ul className="tl-list mcube-recs">
      {items.map(({ id, at, call }) => <li key={id} className="tl-item k-recording"><div className="tl-main"><small className="muted">{fmtDT(at)} \u00b7 {mcubeCallSummary(call)}</small><div className="tl-audio"><audio controls preload="none" src={call.recordingUrl} /></div></div></li>)}
    </ul>
  )
}

export function RecordComposer({ record, ctl }: { record: Row; ctl: RecordActivityController }) {
  if (!ctl.canWrite) return <p className="muted">You have view-only access, so notes and calls cannot be added.</p>
  return (
    <div className="composer composer-main" ref={ctl.composerRef}>
      <Segmented options={TABS} value={ctl.tab} onChange={ctl.setTab} label="Activity type" />
      <div className="composer-body">
        {ctl.tab === 'note' && <NoteForm ctl={ctl} />}
        {ctl.tab === 'call' && <CallForm ctl={ctl} />}
        {ctl.tab === 'meeting' && <MeetingForm ctl={ctl} />}
        {ctl.tab === 'recording' && <><RecordingForm record={record} ctl={ctl} /><McubeRecordings ctl={ctl} /></>}
      </div>
    </div>
  )
}

function formatBytes(size: number) {
  return size >= 1048576 ? (size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(size / 1024)) + ' KB'
}

function TimelineItem({ entry, ctl, own }: { entry: Entry; ctl: RecordActivityController; own: ReturnType<typeof ownNumbers> }) {
  const { user, isAdmin, roleOf } = useCrm()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(entry.body)
  const Icon = KIND_ICONS[entry.kind]
  const mine = entry.kind === 'note' && ctl.canWrite && (isAdmin || entry.authorEmail === user.email)
  const meta = entry.meta ?? {}
  const { telephony } = useCrmSettings()
  const { role: viewerRole } = useCrm()
  const mcubeCall = entry.kind === 'call' ? readMcubeCall(meta) : null
  const mcubeAudio = mcubeCall && mcubeCall.recordingUrl && canHearRecordings(telephony, isAdmin || viewerRole.id === 'manager') ? mcubeCall.recordingUrl : ''
  const url = entry.kind === 'recording' && typeof meta.url === 'string' ? meta.url : ''
  const [unhidden, setUnhidden] = useState(false)
  const editOwn = unhidden ? ownNumbers(false) : own
  const save = async () => {
    if (draft.trim() && (await ctl.edit(entry.id, draft))) setEditing(false)
  }
  const remove = () => ctl.remove(entry.id)
  const role = entry.authorName ? roleOf(entry.authorEmail, entry.authorName) : ''
  const via = entry.kind === 'whatsapp' && meta.via === 'WhatsApp Cloud'
  const apiSummary = entry.kind === 'whatsapp' && typeof meta.apiTemplate === 'string' ? [`API template ${meta.apiTemplate}`, typeof meta.language === 'string' ? meta.language : '', typeof meta.trigger === 'string' ? `Trigger: ${meta.trigger}` : '', typeof meta.status === 'string' ? meta.status : ''].filter(Boolean).join(' · ') : ''
  const move = entry.kind === 'status' && typeof meta.from === 'string' && typeof meta.to === 'string' ? { from: meta.from, to: meta.to } : null
  const avatar = 1 + [...entry.authorName].reduce((sum, char) => sum + char.charCodeAt(0), 0) % AVATAR_COUNT
  if (entry.voidedBy) return (
    <li className={'tl-item k-' + entry.kind}>
      <span className="tl-ico"><Icon size={13} /></span>
      <div className="tl-main">
        <p className="tl-body muted">{KIND_LABELS[entry.kind]} removed by {entry.voidedBy === entry.authorEmail ? entry.authorName : entry.voidedBy} <small>{fmtDT(entry.at)}</small></p>
      </div>
    </li>
  )
  return (
    <li className={'tl-item k-' + entry.kind}>
      {entry.authorName ? <span className={'av av-' + avatar}>{initials(entry.authorName)}</span> : <span className="tl-ico"><Icon size={13} /></span>}
      <div className="tl-main">
        <div className="tl-head"><b>{entry.authorName || KIND_LABELS[entry.kind]}</b>{role && <span className="tl-role">{role}</span>}<span className="tl-kind">{KIND_LABELS[entry.kind]}</span>{via && <span className="tl-kind">via WhatsApp Cloud</span>}<small>{fmtRelative(entry.at)} · {fmtDT(entry.at)}{entry.editedAt && ' · edited'}</small>
          {mine && !editing && <span className="tl-acts"><IconButton label="Edit note" icon={<Pencil size={13} />} onClick={() => { setDraft(entry.body); setEditing(true) }} /><IconButton label="Delete note" icon={<Trash2 size={13} />} onClick={remove} /></span>}</div>
        {move && <div className="tl-move"><RecordStatusChip config={ctl.config} value={move.from} /><span>→</span><RecordStatusChip config={ctl.config} value={move.to} /></div>}
        {editing ? <>
          <textarea rows={3} maxLength={MAX_ACTIVITY_BODY} value={editOwn.hide(draft)} readOnly={editOwn.locked(draft)} onChange={event => setDraft(editOwn.restore(event.target.value, draft))} />
          {editOwn.locked(draft) && <Button size="sm" onClick={() => { setUnhidden(true); logReveal(`${ctl.config.module} timeline ${entry.id}`) }}>Reveal</Button>}
          <div className="form-actions"><Button onClick={() => setEditing(false)}>Cancel</Button><Button variant="primary" disabled={!draft.trim()} onClick={save}>Save</Button></div>
        </> : <p className="tl-body">{own.hide(mcubeCall ? mcubeCallSummary(mcubeCall) : entry.body)}</p>}
        {mcubeAudio && <div className="tl-audio"><audio controls preload="none" src={mcubeAudio} /></div>}
        {apiSummary && <small className="tl-api muted">{apiSummary}</small>}
        {url && <div className="tl-audio"><audio controls preload="none" src={url} /><small className="muted">{[typeof meta.fileName === 'string' ? meta.fileName : '', typeof meta.size === 'number' ? formatBytes(meta.size) : '', typeof meta.duration === 'number' ? formatElapsed(meta.duration) : ''].filter(Boolean).join(' · ')}</small></div>}
      </div>
    </li>
  )
}

export function RecordTimeline({ record, ctl }: { record: Row; ctl: RecordActivityController }) {
  const own = ownNumbers(usePhoneMasked(), record.phone, record.altPhone, record.cpPhone)
  const entries = useMemo<Entry[]>(
    () => ctl.items.map((item): Entry => ({ id: item.id, at: item.at, kind: item.kind, authorName: item.author_name, authorEmail: item.author_email, body: item.body, meta: item.meta, editedAt: item.edited_at, voidedBy: item.voided_by })).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    [ctl.items],
  )
  return (
    <>
      {ctl.state === 'loading' && <SkeletonRows rows={3} label="Loading timeline" />}
      {ctl.state === 'unavailable' && <p className="muted inline-note">Timeline not available</p>}
      {ctl.state === 'error' && <p className="login-err">Couldn't load the latest timeline entries: {ctl.error}</p>}
      <ul className="tl-list">{entries.map(entry => <TimelineItem key={entry.id} entry={entry} ctl={ctl} own={own} />)}</ul>
    </>
  )
}
