import { useRef, useState } from 'react'
import { addDoc, collection, deleteDoc, doc, limit, orderBy, setDoc, updateDoc } from 'firebase/firestore'
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage'
import { Megaphone } from 'lucide-react'
import { db, storage } from '../firebase'
import { canCreate } from '../auth/roles'
import { useCrm } from '../crm/context'
import { ConfirmDialog } from '../ui/Dialog'
import { LoadError } from '../ui/LoadError'
import { Empty, todayIst } from './hrUi'
import { useCollection, useDocument, useEmployees, useMyEmployee } from './store'
import '../styles/hr.css'

type Notice = { title: string; body: string; audience: 'all' | 'department'; department?: string; from: string; to: string; requiresAck: boolean; pdfPath?: string; pdfName?: string; createdAt: number; createdBy: string }
type Ack = { at: number; name: string }

const MAX_PDF = 10 * 1024 * 1024
const NOTICE_PAGE = 50
const visibleTo = (notice: Notice, department: string | undefined, today: string) =>
  notice.from <= today && today <= notice.to && (notice.audience === 'all' || (Boolean(department) && notice.department === department))

function AckRow({ id, email, name, notify }: { id: string; email: string; name: string; notify: (message: string) => void }) {
  const mine = useDocument<Ack>(`hr_notices/${id}/acks`, email)
  if (mine.loading) return null
  if (mine.data) return <span className="muted">Acknowledged</span>
  const acknowledge = async () => {
    try { await setDoc(doc(db, 'hr_notices', id, 'acks', email), { at: Date.now(), name }) } catch { notify('Could not acknowledge. Try again.') }
  }
  return <button className="btn" onClick={() => void acknowledge()}>Acknowledge</button>
}

function AckCount({ id, audience }: { id: string; audience: number }) {
  const acks = useCollection<Ack>(`hr_notices/${id}/acks`, [], id)
  return (
    <details className="hr-acks">
      <summary>{acks.rows.length} of {audience} acknowledged</summary>
      <span className="muted">{acks.rows.map(row => row.name).join(', ') || 'No one yet'}</span>
    </details>
  )
}

function NoticeForm({ departments, author, onDone, notify }: { departments: string[]; author: string; onDone: () => void; notify: (message: string) => void }) {
  const today = todayIst()
  const [form, setForm] = useState({ title: '', body: '', audience: 'all' as Notice['audience'], department: departments[0] ?? '', from: today, to: today, requiresAck: false })
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm({ ...form, [key]: value })
  const save = async () => {
    if (!form.title.trim() || !form.body.trim()) return notify('Add a title and the notice text')
    if (form.to < form.from) return notify('The end date is before the start date')
    if (form.audience === 'department' && !form.department) return notify('Choose a department')
    if (file && (file.type !== 'application/pdf' || file.size > MAX_PDF)) return notify('Attach a PDF up to 10 MB')
    setBusy(true)
    try {
      const notice: Notice = { title: form.title.trim(), body: form.body.trim(), audience: form.audience, ...(form.audience === 'department' ? { department: form.department } : {}), from: form.from, to: form.to, requiresAck: form.requiresAck, createdAt: Date.now(), createdBy: author }
      const created = await addDoc(collection(db, 'hr_notices'), notice)
      if (file) {
        const path = `hr/notices/${created.id}/${file.name.replace(/[^\w.-]/g, '_')}`
        await uploadBytes(ref(storage, path), file, { contentType: 'application/pdf' })
        await updateDoc(created, { pdfPath: path, pdfName: file.name })
      }
      notify('Notice published')
      onDone()
    } catch {
      notify('Could not publish the notice')
    }
    setBusy(false)
  }
  return (
    <div className="hr-form">
      <label className="in"><span>Title</span><input value={form.title} maxLength={120} onChange={event => set('title', event.target.value)} /></label>
      <label className="in"><span>Notice</span><textarea rows={4} maxLength={2000} value={form.body} onChange={event => set('body', event.target.value)} /></label>
      <div className="two-col">
        <label className="in"><span>For</span><select value={form.audience} onChange={event => set('audience', event.target.value as Notice['audience'])}><option value="all">Everyone</option><option value="department">One department</option></select></label>
        {form.audience === 'department' && <label className="in"><span>Department</span><select value={form.department} onChange={event => set('department', event.target.value)}>{departments.map(name => <option key={name}>{name}</option>)}</select></label>}
      </div>
      <div className="two-col">
        <label className="in"><span>Show from</span><input type="date" value={form.from} onChange={event => set('from', event.target.value)} /></label>
        <label className="in"><span>Show until</span><input type="date" value={form.to} onChange={event => set('to', event.target.value)} /></label>
      </div>
      <label className="chk-row"><input type="checkbox" checked={form.requiresAck} onChange={event => set('requiresAck', event.target.checked)} />Ask staff to acknowledge</label>
      <label className="in"><span>PDF (optional)</span><input type="file" accept="application/pdf" onChange={event => setFile(event.target.files?.[0] ?? null)} /></label>
      <div className="hr-actions"><button className="btn" onClick={onDone}>Cancel</button><button className="btn pri" disabled={busy} onClick={() => void save()}>Publish</button></div>
    </div>
  )
}

export function NoticesCard({ notify }: { notify: (message: string) => void }) {
  const { role, user } = useCrm()
  const email = user.email.toLowerCase()
  const isHr = canCreate(role, 'hr-employees')
  const [pages, setPages] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const size = pages * NOTICE_PAGE
  // One extra row tells whether older notices exist.
  const notices = useCollection<Notice>('hr_notices', [orderBy('createdAt', 'desc'), limit(size + 1)], `${size}:${attempt}`)
  // A failed listen empties the rows; keep showing the ones already read.
  const lastRows = useRef(notices.rows)
  if (!notices.error) lastRows.current = notices.rows
  const rows = lastRows.current
  const mine = useMyEmployee(email)
  const employees = useEmployees(isHr)
  const [creating, setCreating] = useState(false)
  const [deleting, setDeleting] = useState<string | null>(null)
  const today = todayIst()
  const departments = [...new Set(employees.rows.map(item => item.department).filter((name): name is string => Boolean(name)))].sort()
  const list = rows.slice(0, size).filter(notice => isHr || visibleTo(notice, mine.employee?.department, today))
  const older = !notices.error && rows.length > size || (notices.loading && pages > 1)
  const audienceSize = (notice: Notice) => employees.rows.filter(item => item.email && item.status !== 'exited' && (notice.audience === 'all' || item.department === notice.department)).length
  const remove = async (id: string) => { setDeleting(null); try { await deleteDoc(doc(db, 'hr_notices', id)) } catch { notify('Could not delete') } }
  const open = async (path: string) => { try { window.open(await getDownloadURL(ref(storage, path)), '_blank', 'noopener') } catch { notify('Could not open the file') } }
  if (!isHr && !list.length && !older && !notices.error) return null
  return (
    <div className="panel hr-notices">
      <div className="ph"><h3><Megaphone size={14} /> Notices</h3>{isHr && !creating && <button className="btn" onClick={() => setCreating(true)}>New notice</button>}</div>
      {creating && <NoticeForm departments={departments} author={email} onDone={() => setCreating(false)} notify={notify} />}
      {list.map(notice => {
        const id = notice.id
        const active = visibleTo(notice, mine.employee?.department, today)
        return (
          <div key={id} className="hr-notice">
            <b>{notice.title}</b>
            <p>{notice.body}</p>
            <small className="muted">{notice.audience === 'department' ? notice.department : 'Everyone'} · {notice.from} to {notice.to}</small>
            {notice.pdfPath && <button className="btn" onClick={() => void open(notice.pdfPath!)}>{notice.pdfName ?? 'Open PDF'}</button>}
            {notice.requiresAck && active && <AckRow id={id} email={email} name={user.name} notify={notify} />}
            {isHr && <div className="hr-actions">{notice.requiresAck && <AckCount id={id} audience={audienceSize(notice)} />}<button className="btn" onClick={() => setDeleting(id)}>Delete</button></div>}
          </div>
        )
      })}
      {isHr && !list.length && !creating && !notices.error && <Empty>No notices yet.</Empty>}
      {!isHr && !list.length && older && <Empty>No recent notices for you.</Empty>}
      {notices.error && <LoadError message="Couldn't load the notices." detail={notices.error} onRetry={() => setAttempt(attempt + 1)} />}
      {older && <button className="btn" disabled={notices.loading} onClick={() => setPages(pages + 1)}>Load more</button>}
      {deleting && <ConfirmDialog title="Delete notice" body="This removes the notice for everyone it was sent to." confirmLabel="Delete notice" destructive onConfirm={() => void remove(deleting)} onCancel={() => setDeleting(null)} />}
    </div>
  )
}
