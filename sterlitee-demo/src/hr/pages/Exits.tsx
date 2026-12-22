import { useState } from 'react'
import { doc, updateDoc } from 'firebase/firestore'
import { DoorOpen } from 'lucide-react'
import { Chip, TopBar } from '../../ui'
import { fmtDate, inr } from '../../data/util'
import { db } from '../../firebase'
import { hrClear, hrFnf, hrIssueLetter } from '../api'
import type { HrSettings } from '../settings'
import { useAllRequests, useCollection } from '../store'
import { Banner } from '../../ui/Banner'
import { EmptyState } from '../../ui/EmptyState'
import '../../styles/hr-exits.css'
import { LoadMore, useVisibleRows } from '../../ui/useVisibleRows'

type Asset = { id: string; name: string; returned: boolean; recovery?: number }
type Handover = { text: string; done: boolean }
type Clearance = { by: string; at: number; note?: string }
type FnfLine = { name: string; amount: number }
type Fnf = { earnings: FnfLine[]; deductions: FnfLine[]; gratuityYears: number; total: number; net: number; computedAt?: number }
type ExitRecord = {
  id: string
  empId: string
  email: string
  name: string
  department?: string
  reason?: string
  resignedOn: string
  noticeDays: number
  lastWorkingDay: string
  status: 'notice' | 'exited'
  clearances?: Record<string, Clearance>
  handover?: Handover[]
  assets?: Asset[]
  fnf?: Fnf
}
type ExitsProps = { settings: HrSettings; notify: (message: string) => void }

const DEFAULT_CLEARANCES = [{ id: 'manager', label: 'Reporting manager' }, { id: 'accounts', label: 'Accounts' }, { id: 'hr', label: 'HR' }]

const daysLeft = (date: string) => Math.ceil((Date.parse(`${date}T00:00:00Z`) - Date.now()) / 86400000)

function Lines({ title, lines }: { title: string; lines: FnfLine[] }) {
  return lines.length ? <div className="ex-lines"><b>{title}</b>{lines.map((line, index) => <div key={line.name + index}><span>{line.name}</span><span className="num">{inr(line.amount)}</span></div>)}</div> : null
}

export function Exits({ settings, notify }: ExitsProps) {
  const exits = useCollection<ExitRecord>('hr_exits', [], 'all')
  const requests = useAllRequests(true)
  const [openId, setOpenId] = useState('')
  const [busy, setBusy] = useState(false)
  const [newItem, setNewItem] = useState('')
  const [templateId, setTemplateId] = useState('')
  const waiting = requests.rows.filter(request => request.type === 'resignation' && request.status === 'pending')
  const rows = [...exits.rows].sort((a, b) => a.lastWorkingDay.localeCompare(b.lastWorkingDay))
  const current = rows.find(item => item.id === openId)
  const pagedWaiting = useVisibleRows(waiting)
  const pagedExits = useVisibleRows(rows)
  const clearances = settings.exitClearances?.length ? settings.exitClearances : DEFAULT_CLEARANCES

  const run = async (action: () => Promise<{ ok: boolean; error?: string }>, done: string) => {
    setBusy(true)
    const result = await action()
    setBusy(false)
    notify(result.ok ? done : result.error ?? 'Something went wrong')
  }
  const save = (exit: ExitRecord, changes: Partial<ExitRecord>) => run(async () => {
    try {
      await updateDoc(doc(db, 'hr_exits', exit.id), changes)
      return { ok: true }
    } catch {
      return { ok: false, error: 'Could not save. You may not have permission.' }
    }
  }, 'Saved')
  const relieving = settings.letterTemplates.find(template => /reliev/i.test(template.name))
  const chosenTemplate = templateId || relieving?.id || ''

  return (<>
    <TopBar title="Exits" icon={<DoorOpen size={16} />} />
    <div className="pad">
      {!!waiting.length && (
        <div className="panel">
          <h3>Resignations awaiting approval</h3>
          <ul className="ex-list">{pagedWaiting.visible.map(request => <li key={request.id} className="ex-row"><b>{request.employeeEmail}</b><span className="muted">{String(request.payload.reason ?? '') || 'No reason given'}</span><Chip v="Pending" color="yellow" /></li>)}</ul>
          <LoadMore {...pagedWaiting} />
        </div>
      )}
      <div className="panel">
        <h3>Exits</h3>
        {exits.error && <Banner tone="bad">{exits.error}</Banner>}
        <ul className="ex-list">
          {pagedExits.visible.map(exit => (
            <li key={exit.id} className="ex-row">
              <button className="ex-head" aria-expanded={openId === exit.id} onClick={() => setOpenId(openId === exit.id ? '' : exit.id)}>
                <b className="ex-name">{exit.name}</b>
                <span className="ex-cell"><small>Department</small>{exit.department || '—'}</span>
                <span className="ex-cell"><small>Last working day</small>{fmtDate(exit.lastWorkingDay)}</span>
                <span className="ex-cell"><small>Notice</small>{exit.status === 'exited' ? 'Left' : daysLeft(exit.lastWorkingDay) >= 0 ? `${daysLeft(exit.lastWorkingDay)} days left` : 'Ended'}</span>
                <Chip v={exit.status === 'exited' ? 'Exited' : 'Serving notice'} color={exit.status === 'exited' ? 'gray' : 'orange'} />
              </button>
            </li>
          ))}
          {!rows.length && !exits.loading && <EmptyState message="No exits in progress." />}
        </ul>
        <LoadMore {...pagedExits} />
      </div>

      {current && (
        <div className="ex-detail">
          <div className="panel">
            <h3>Clearances</h3>
            <ul className="ex-list">
              {clearances.map(department => {
                const cleared = current.clearances?.[department.id]
                return (
                  <li key={department.id} className="ex-row ex-line">
                    <span>{department.label}</span>
                    {cleared ? <span className="muted">Cleared by {cleared.by}</span> : <button className="btn" disabled={busy} onClick={() => void run(() => hrClear({ empId: current.empId, dept: department.id }), `${department.label} cleared`)}>Mark cleared</button>}
                  </li>
                )
              })}
            </ul>
          </div>

          <div className="panel">
            <h3>Handover checklist</h3>
            <ul className="ex-list">
              {(current.handover ?? []).map((item, index) => (
                <li key={index} className="ex-row ex-line">
                  <label className="ex-check"><input type="checkbox" checked={item.done} onChange={event => void save(current, { handover: (current.handover ?? []).map((entry, at) => (at === index ? { ...entry, done: event.target.checked } : entry)) })} /><span>{item.text}</span></label>
                </li>
              ))}
            </ul>
            <div className="ex-add">
              <input aria-label="New handover item" value={newItem} maxLength={120} placeholder="e.g. Hand over open leads" onChange={event => setNewItem(event.target.value)} />
              <button className="btn" disabled={busy || !newItem.trim()} onClick={() => { void save(current, { handover: [...(current.handover ?? []), { text: newItem.trim(), done: false }] }); setNewItem('') }}>Add</button>
            </div>
          </div>

          <div className="panel">
            <h3>Assets to return</h3>
            <ul className="ex-list">
              {(current.assets ?? []).map((asset, index) => (
                <li key={asset.id} className="ex-row ex-line">
                  <label className="ex-check"><input type="checkbox" checked={asset.returned} onChange={event => void save(current, { assets: (current.assets ?? []).map((entry, at) => (at === index ? { ...entry, returned: event.target.checked } : entry)) })} /><span>{asset.name || asset.id}</span></label>
                  {!asset.returned && <label className="ex-recover">Recovery ₹<input type="number" min={0} inputMode="numeric" aria-label={`Recovery for ${asset.name}`} defaultValue={asset.recovery ?? 0} onBlur={event => void save(current, { assets: (current.assets ?? []).map((entry, at) => (at === index ? { ...entry, recovery: Math.max(0, Number(event.target.value) || 0) } : entry)) })} /></label>}
                </li>
              ))}
              {!(current.assets ?? []).length && <EmptyState message="No assets were issued." />}
            </ul>
          </div>

          <div className="panel">
            <div className="ph"><h3>Full and final settlement</h3><button className="btn pri" disabled={busy} onClick={() => void run(() => hrFnf(current.empId), 'Settlement computed')}>{current.fnf ? 'Recompute' : 'Compute F&F'}</button></div>
            {current.fnf ? (
              <div className="ex-fnf">
                <Lines title="Payable" lines={current.fnf.earnings} />
                <Lines title="Recoveries" lines={current.fnf.deductions} />
                <div className="ex-line"><b>Net payable</b><b className="num">{inr(current.fnf.net)}</b></div>
                {current.fnf.net < 0 && <div className="note">Negative: the employee owes the company this amount.</div>}
              </div>
            ) : <EmptyState message="Not computed yet." />}
          </div>

          <div className="panel">
            <h3>Relieving letter</h3>
            {settings.letterTemplates.length ? (
              <div className="ex-add">
                <select aria-label="Letter template" value={chosenTemplate} onChange={event => setTemplateId(event.target.value)}>
                  <option value="">Choose a template</option>
                  {settings.letterTemplates.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
                </select>
                <button className="btn" disabled={busy || !chosenTemplate} onClick={() => void run(() => hrIssueLetter({ empId: current.empId, templateId: chosenTemplate, email: true }), 'Letter issued and emailed')}>Issue and email</button>
              </div>
            ) : <EmptyState message="Add a relieving letter template in HR Settings." action={{ label: 'Open HR Settings', onClick: () => { location.hash = '#/hr-settings' } }} />}
          </div>
        </div>
      )}
    </div>
  </>)
}
