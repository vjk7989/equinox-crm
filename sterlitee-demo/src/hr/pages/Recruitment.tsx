import { useState } from 'react'
import { addDoc, arrayUnion, collection, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore'
import { ref, uploadBytes } from 'firebase/storage'
import { Plus, X } from 'lucide-react'
import { db, storage } from '../../firebase'
import { fmtDate } from '../../data/util'
import { hrIssueLetter, hrSubmit, openStoredFile } from '../api'
import { saveDocument } from '../../auth/sharedStore'
import { TASKS_STORE } from '../../data/records'
import { newEmployeeId } from '../employeeForm'
import { buildInterviewTask, offerState, OFFER_STATUSES, type InterviewInput, type OfferStatus } from '../interviews'
import type { HrEnv } from '../env'
import { Empty, Pill, REQUEST_LABELS, STATUS_TONE, Tabs, describeRequest, todayIst } from '../hrUi'
import { useAllRequests, useCollection, useEmployees, useMyRequests, type WithId } from '../store'
import '../../styles/hr.css'

type Candidate = {
  name: string; email?: string; phone?: string; position: string; stage: string; createdAt: number; resume?: string
  feedback?: { by: string; at: number; text: string }[]
  offer?: { designation: string; department?: string; joinDate: string; ctc?: string; status?: OfferStatus; respondBy?: string }
  interviews?: { round: string; start: string; minutes: number; interviewer: string; taskId?: string }[]
  employeeId?: string
}
type Cand = WithId<Candidate>

const TABS = [{ id: 'board', label: 'Candidates' }, { id: 'requisitions', label: 'Requisitions' }] as const
type TabId = (typeof TABS)[number]['id']

function CandidateModal({ env, onClose }: { env: HrEnv; onClose: () => void }) {
  const [form, setForm] = useState({ name: '', email: '', phone: '', position: '' })
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    if (!form.name.trim() || !form.position.trim()) return setError('Name and position are required')
    if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) return setError('Enter a valid email')
    if (file && file.size > 10 * 1024 * 1024) return setError('Resume must be 10 MB or smaller')
    setBusy(true)
    try {
      const created = await addDoc(collection(db, 'hr_candidates'), { name: form.name.trim(), email: form.email.trim().toLowerCase(), phone: form.phone.trim(), position: form.position.trim(), stage: env.settings.candidateStages[0] ?? 'Applied', createdAt: Date.now() })
      if (file) {
        const path = `hr/candidates/${created.id}/${file.name.replace(/[^\w.-]+/g, '_')}`
        await uploadBytes(ref(storage, path), file)
        await updateDoc(created, { resume: path })
      }
      onClose()
    } catch {
      setError('Could not save')
      setBusy(false)
    }
  }
  return (
    <div className="ov" onMouseDown={busy ? undefined : onClose}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h"><span style={{ flex: 1 }}>Add candidate</span><button className="ico" disabled={busy} onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <label className="in"><span>Name</span><input value={form.name} onChange={event => setForm({ ...form, name: event.target.value })} /></label>
          <label className="in"><span>Position</span><input value={form.position} onChange={event => setForm({ ...form, position: event.target.value })} /></label>
          <label className="in"><span>Email</span><input type="email" inputMode="email" autoCapitalize="none" value={form.email} onChange={event => setForm({ ...form, email: event.target.value })} /></label>
          <label className="in"><span>Phone</span><input inputMode="tel" value={form.phone} onChange={event => setForm({ ...form, phone: event.target.value })} /></label>
          <label className="in"><span>Resume (optional)</span><input type="file" accept=".pdf,.doc,.docx" onChange={event => setFile(event.target.files?.[0] ?? null)} /></label>
          {error && <em className="err">{error}</em>}
        </div>
        <div className="mo-f"><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={() => void save()}>Add</button></div>
      </div>
    </div>
  )
}

function OfferModal({ env, candidate, onClose }: { env: HrEnv; candidate: Cand; onClose: () => void }) {
  const offerTemplates = env.settings.letterTemplates
  const [designation, setDesignation] = useState(candidate.offer?.designation ?? candidate.position)
  const [department, setDepartment] = useState(candidate.offer?.department ?? '')
  const [joinDate, setJoinDate] = useState(candidate.offer?.joinDate ?? todayIst())
  const [templateId, setTemplateId] = useState(offerTemplates.find(item => /offer/i.test(item.name))?.id ?? offerTemplates[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const create = async () => {
    if (!designation.trim() || !joinDate) return setError('Designation and join date are required')
    setBusy(true)
    const id = newEmployeeId()
    try {
      await setDoc(doc(db, 'hr_employees', id), {
        id, name: candidate.name, ...(candidate.email ? { email: candidate.email } : {}), designation: designation.trim(), ...(department ? { department } : {}), joinDate, status: 'pre-joining',
        ...(env.settings.entities[0] ? { entity: env.settings.entities[0].id } : {}), managerEmpId: '', managerEmail: '', shiftId: '',
      })
      await updateDoc(doc(db, 'hr_candidates', candidate.id), { employeeId: id, offer: { designation: designation.trim(), department, joinDate } })
      let note = 'Employee created'
      if (templateId) {
        const letter = await hrIssueLetter({ empId: id, templateId, ...(candidate.email ? { email: candidate.email } : {}) })
        note = letter.ok ? 'Employee created and offer letter issued' : `Employee created. Letter failed: ${letter.error}`
      }
      env.notify(note)
      onClose()
    } catch {
      setError('Could not create the employee')
      setBusy(false)
    }
  }
  return (
    <div className="ov" onMouseDown={busy ? undefined : onClose}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h"><span style={{ flex: 1 }}>Create employee: {candidate.name}</span><button className="ico" disabled={busy} onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <label className="in"><span>Designation</span><input value={designation} onChange={event => setDesignation(event.target.value)} /></label>
          <label className="in"><span>Department</span><select value={department} onChange={event => setDepartment(event.target.value)}><option value="">None</option>{env.settings.departments.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></label>
          <label className="in"><span>Joining date</span><input type="date" value={joinDate} onChange={event => setJoinDate(event.target.value)} /></label>
          <label className="in"><span>Offer letter template</span><select value={templateId} onChange={event => setTemplateId(event.target.value)}><option value="">Do not issue a letter</option>{offerTemplates.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
          {error && <em className="err">{error}</em>}
        </div>
        <div className="mo-f"><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={() => void create()}>Create employee</button></div>
      </div>
    </div>
  )
}

// The shared tasks document is edited by many people, so the write is retried against the version it was read at.
async function appendTask(row: Record<string, string | number>): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const snapshot = await getDoc(doc(db, 'shared_documents', 'tasks'))
    const data = snapshot.exists() ? (snapshot.data() as { doc?: unknown; updatedAt?: unknown }) : null
    const next = TASKS_STORE.add(TASKS_STORE.fromRemote(data?.doc), row)
    const result = await saveDocument('tasks', TASKS_STORE.toRemote(next), data ? String(data.updatedAt ?? '') : '')
    if (result === 'saved') return true
    if (result === 'failed') return false
  }
  return false
}

function InterviewModal({ env, candidate, onClose }: { env: HrEnv; candidate: Cand; onClose: () => void }) {
  const interviewers = (useEmployees().rows).filter(row => row.crmName && row.status !== 'exited')
  const [round, setRound] = useState('')
  const [start, setStart] = useState('')
  const [minutes, setMinutes] = useState('45')
  const [interviewer, setInterviewer] = useState(interviewers[0]?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const save = async () => {
    const person = interviewers.find(row => row.id === interviewer)
    const input: InterviewInput = { round, start: start ? new Date(start).toISOString() : '', minutes: Number(minutes), interviewerName: person?.name ?? '', crmName: person?.crmName ?? '' }
    const built = env.settings.interviews.addToCalendar ? buildInterviewTask(candidate, input, env.settings) : null
    if (built && 'error' in built) return setError(String(built.error))
    if (!built && (!round.trim() || !start)) return setError('Name the round and choose a time')
    setBusy(true)
    setError('')
    if (built && !(await appendTask(built))) {
      setBusy(false)
      return setError('Could not add the interview to the task list. Try again.')
    }
    try {
      await updateDoc(doc(db, 'hr_candidates', candidate.id), { interviews: arrayUnion({ round: round.trim(), start: new Date(start).toISOString(), minutes: Number(minutes), interviewer: person?.name ?? '', ...(built && !('error' in built) ? { taskId: String(built.id) } : {}) }) })
      env.notify(built ? 'Interview scheduled and added to the interviewer\'s calendar' : 'Interview recorded')
      onClose()
    } catch {
      setError('Could not save the interview')
      setBusy(false)
    }
  }
  return (
    <div className="ov" onMouseDown={busy ? undefined : onClose}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h"><span style={{ flex: 1 }}>Schedule interview: {candidate.name}</span><button className="ico" disabled={busy} onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <label className="in"><span>Round</span><input value={round} placeholder="Technical round" onChange={event => setRound(event.target.value)} /></label>
          <label className="in"><span>Date and time</span><input type="datetime-local" value={start} onChange={event => setStart(event.target.value)} /></label>
          <label className="in"><span>Duration (minutes)</span><input inputMode="numeric" value={minutes} onChange={event => setMinutes(event.target.value)} /></label>
          <label className="in"><span>Interviewer</span><select value={interviewer} onChange={event => setInterviewer(event.target.value)}>{interviewers.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
          <p className="hr-muted">{env.settings.interviews.addToCalendar ? `Only the candidate's name${env.settings.interviews.showPosition ? ' and position' : ''} go on the interviewer's calendar.` : 'Calendar sync for interviews is switched off in HR Settings.'}</p>
          {error && <em className="err">{error}</em>}
        </div>
        <div className="mo-f"><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={() => void save()}>Schedule</button></div>
      </div>
    </div>
  )
}

function CandidateCard({ env, candidate, onOffer }: { env: HrEnv; candidate: Cand; onOffer: () => void }) {
  const [note, setNote] = useState('')
  const [open, setOpen] = useState(false)
  const [interviewing, setInterviewing] = useState(false)
  const stages = env.settings.candidateStages
  const move = (stage: string) => updateDoc(doc(db, 'hr_candidates', candidate.id), { stage }).catch(() => env.notify('Could not move candidate'))
  const addNote = async () => {
    if (!note.trim()) return
    await updateDoc(doc(db, 'hr_candidates', candidate.id), { feedback: arrayUnion({ by: env.user.email, at: Date.now(), text: note.trim() }) }).catch(() => env.notify('Could not save'))
    setNote('')
  }
  const offered = candidate.stage === 'Offered' || candidate.stage === 'Joined'
  const state = offerState(candidate.offer, todayIst())
  const setOffer = (patch: Record<string, string>) => updateDoc(doc(db, 'hr_candidates', candidate.id), Object.fromEntries(Object.entries(patch).map(([key, value]) => [`offer.${key}`, value]))).catch(() => env.notify('Could not save'))
  return (
    <div className="hr-card">
      <div className="hr-row"><b>{candidate.name}</b><span className="hr-muted">{candidate.position}</span></div>
      <span className="hr-muted">{[candidate.email, candidate.phone].filter(Boolean).join(' - ') || 'No contact details'}</span>
      <select aria-label="Stage" value={candidate.stage} onChange={event => void move(event.target.value)}>{(stages.includes(candidate.stage) ? stages : [candidate.stage, ...stages]).map(stage => <option key={stage}>{stage}</option>)}</select>
      <div className="hr-actions">
        <button className="btn" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Feedback'} ({candidate.feedback?.length ?? 0})</button>
        {candidate.resume && <button className="btn" onClick={() => void openStoredFile(candidate.resume as string)}>Resume</button>}
        <button className="btn" onClick={() => setInterviewing(true)}>Schedule interview</button>
        {offered && !candidate.employeeId && <button className="btn pri" onClick={onOffer}>Create employee</button>}
        {candidate.employeeId && <a className="btn" href={`#/hr-employees/${candidate.employeeId}`}>Open employee</a>}
      </div>
      {(candidate.interviews ?? []).map((item, index) => <span className="hr-muted" key={index}>{item.round}: {new Date(item.start).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })} with {item.interviewer}</span>)}
      {offered && (
        <div className="hr-line two">
          <select aria-label="Offer status" value={candidate.offer?.status ?? ''} onChange={event => void setOffer({ status: event.target.value })}><option value="">Offer status</option>{OFFER_STATUSES.map(item => <option key={item} value={item}>{item}</option>)}</select>
          <input type="date" aria-label="Respond by" value={candidate.offer?.respondBy ?? ''} onChange={event => void setOffer({ respondBy: event.target.value })} />
          {state !== 'none' && <Pill tone={state === 'accepted' ? 'good' : state === 'declined' || state === 'expired' ? 'bad' : 'warn'}>{state === 'expired' ? 'Expired' : state}</Pill>}
        </div>
      )}
      {interviewing && <InterviewModal env={env} candidate={candidate} onClose={() => setInterviewing(false)} />}
      {open && (
        <>
          {(candidate.feedback ?? []).map((item, index) => <div className="hr-muted" key={index}>{fmtDate(new Date(item.at).toISOString())} {item.by}: {item.text}</div>)}
          <div className="hr-line two"><input aria-label="Feedback" placeholder="Interview feedback" value={note} onChange={event => setNote(event.target.value)} /><button className="btn" onClick={() => void addNote()}>Add</button></div>
        </>
      )}
    </div>
  )
}

function Board({ env }: { env: HrEnv }) {
  const candidates = useCollection<Candidate>('hr_candidates', [], 'all')
  const [adding, setAdding] = useState(false)
  const [offering, setOffering] = useState<Cand | null>(null)
  const [stage, setStage] = useState('')
  const stages = env.settings.candidateStages
  const rows = candidates.rows.sort((a, b) => b.createdAt - a.createdAt)
  const columns = stage ? [stage] : stages
  return (
    <>
      <div className="hr-toolbar">
        <select aria-label="Stage filter" value={stage} onChange={event => setStage(event.target.value)}><option value="">All stages</option>{stages.map(item => <option key={item}>{item}</option>)}</select>
        <button className="btn pri" onClick={() => setAdding(true)}><Plus size={14} />Add candidate</button>
      </div>
      {candidates.error && <p className="hr-error">{candidates.error}</p>}
      {rows.length ? (
        <div className="hr-board">
          {columns.map(column => {
            const items = rows.filter(item => item.stage === column)
            return <div className="hr-col" key={column}><div className="hr-row"><b>{column}</b><Pill tone="mute">{items.length}</Pill></div>{items.map(item => <CandidateCard key={item.id} env={env} candidate={item} onOffer={() => setOffering(item)} />)}</div>
          })}
        </div>
      ) : <Empty>{candidates.loading ? 'Loading…' : 'No candidates yet.'}</Empty>}
      {adding && <CandidateModal env={env} onClose={() => setAdding(false)} />}
      {offering && <OfferModal env={env} candidate={offering} onClose={() => setOffering(null)} />}
    </>
  )
}

function Requisitions({ env }: { env: HrEnv }) {
  const all = useAllRequests(env.isHr)
  const mine = useMyRequests(env.user.email)
  const rows = (env.isHr ? all.rows : mine.rows).filter(row => row.type === 'requisition')
  const [title, setTitle] = useState('')
  const [department, setDepartment] = useState('')
  const [openings, setOpenings] = useState('1')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    if (!title.trim()) return setError('Give the role a title')
    setBusy(true)
    setError('')
    const result = await hrSubmit({ type: 'requisition', payload: { title: title.trim(), department, openings: Number(openings) || 1, reason: reason.trim() } })
    setBusy(false)
    if (!result.ok) return setError(result.error)
    setTitle('')
    setReason('')
    env.notify('Requisition submitted')
  }
  return (
    <>
      <div className="hr-card">
        <h3>Open a requisition</h3>
        <div className="hr-form">
          <label className="in"><span>Role title</span><input value={title} onChange={event => setTitle(event.target.value)} /></label>
          <label className="in"><span>Department</span><select value={department} onChange={event => setDepartment(event.target.value)}><option value="">None</option>{env.settings.departments.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select></label>
          <label className="in"><span>Openings</span><input inputMode="numeric" value={openings} onChange={event => setOpenings(event.target.value)} /></label>
          <label className="in wide"><span>Reason</span><input value={reason} maxLength={200} onChange={event => setReason(event.target.value)} /></label>
        </div>
        {error && <p className="hr-error">{error}</p>}
        <button className="btn pri" disabled={busy} onClick={() => void submit()}>Submit for approval</button>
      </div>
      {rows.length ? <div className="hr-list">{rows.map(row => (
        <div className="hr-card" key={row.id}><div className="hr-row"><b>{REQUEST_LABELS.requisition}</b><Pill tone={STATUS_TONE[row.status]}>{row.status}</Pill></div><span className="hr-muted">{describeRequest(row)}</span></div>
      ))}</div> : <Empty>No requisitions yet.</Empty>}
    </>
  )
}

export function Recruitment({ env, param }: { env: HrEnv; param: string }) {
  const tab = (TABS.some(item => item.id === param) ? param : 'board') as TabId
  return (
    <div className="hr-page">
      <Tabs tabs={[...TABS]} active={tab} onChange={next => { location.hash = `#/hr-recruitment/${next}` }} />
      {tab === 'board' ? <Board env={env} /> : <Requisitions env={env} />}
    </div>
  )
}
