import { useMemo, useState } from 'react'
import { doc, setDoc, writeBatch } from 'firebase/firestore'
import { Download, Network, Plus, Search, Upload, X } from 'lucide-react'
import { db } from '../../firebase'
import { fmtDate } from '../../data/util'
import { buildImportDocs, csvTemplate, previewEmployeeCsv, type CsvPreview } from '../employeeCsv'
import { EMPLOYEE_STATUSES, addDays, blankEmployee, newEmployeeId, toEmployeeDoc, validateEmployee, type EmployeeForm } from '../employeeForm'
import type { HrEnv } from '../env'
import { Empty, Pill, todayIst } from '../hrUi'
import { useEmployees, type EmployeeRecord, type WithId } from '../store'
import { EmployeeFields, EmployeeFile, stateTone } from './EmployeeFile'
import '../../styles/hr.css'

type Row = WithId<EmployeeRecord>

function AddModal({ env, employees, onClose }: { env: HrEnv; employees: Row[]; onClose: () => void }) {
  const [form, setForm] = useState<EmployeeForm>(() => ({ ...blankEmployee(env.settings, todayIst()), probationEnd: addDays(todayIst(), env.settings.probationDays) }))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const save = async () => {
    const id = newEmployeeId()
    const found = validateEmployee(form, id, employees, env.directory.users.map(user => user.name))
    setErrors(found)
    if (Object.keys(found).length) return
    setBusy(true)
    try {
      await setDoc(doc(db, 'hr_employees', id), { id, ...toEmployeeDoc(form, employees.find(item => item.id === form.managerEmpId)?.email ?? '') })
      env.notify('Employee added')
      location.hash = `#/hr-employees/${id}`
      onClose()
    } catch {
      env.notify('Could not save')
      setBusy(false)
    }
  }
  return (
    <div className="ov" onMouseDown={busy ? undefined : onClose}>
      <div className="modal wide" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h"><span style={{ flex: 1 }}>Add employee</span><button className="ico" disabled={busy} onClick={onClose}><X size={16} /></button></div>
        <div className="pad"><EmployeeFields form={form} setForm={setForm} errors={errors} env={env} employees={employees} empId="" /></div>
        <div className="mo-f"><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={() => void save()}>Add</button></div>
      </div>
    </div>
  )
}

function ImportModal({ env, employees, onClose }: { env: HrEnv; employees: Row[]; onClose: () => void }) {
  const [preview, setPreview] = useState<CsvPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ok = preview?.rows.filter(row => row.state === 'ok') ?? []
  const read = async (file: File | undefined) => {
    setError('')
    if (!file) return setPreview(null)
    if (file.size > 2 * 1024 * 1024) return setError('The file must be 2 MB or smaller')
    setPreview(previewEmployeeCsv(await file.text(), employees, env.settings.departments.map(item => item.name), todayIst()))
  }
  const download = () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([csvTemplate()], { type: 'text/csv' }))
    link.download = 'employees-template.csv'
    link.click()
    URL.revokeObjectURL(link.href)
  }
  const run = async () => {
    setBusy(true)
    setError('')
    try {
      const docs = buildImportDocs(preview?.rows ?? [], employees, env.settings)
      // Each row is one write, or two when a date of birth goes to the restricted doc; batches stay well under 500 operations.
      for (let at = 0; at < docs.length; at += 200) {
        const batch = writeBatch(db)
        for (const item of docs.slice(at, at + 200)) {
          batch.set(doc(db, 'hr_employees', item.id), item.doc)
          if (item.dob) batch.set(doc(db, 'hr_private', item.id), { personal: { dob: item.dob } }, { merge: true })
        }
        await batch.commit()
      }
      env.notify(`Imported ${docs.length} employee(s)`)
      onClose()
    } catch {
      setError('Import failed part-way. Re-upload the file: rows already imported are skipped by email.')
      setBusy(false)
    }
  }
  return (
    <div className="ov" onMouseDown={busy ? undefined : onClose}>
      <div className="modal wide" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h"><span style={{ flex: 1 }}>Import employees from CSV</span><button className="ico" disabled={busy} onClick={onClose}><X size={16} /></button></div>
        <div className="pad hr-page">
          <p className="hr-muted">Columns: name, joinDate (required), email, department, designation, managerEmail, status, dob. Only these are imported; salary and ID numbers are added in each employee file.</p>
          <div className="hr-actions"><button className="btn" onClick={download}><Download size={14} />Download template</button><input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={event => void read(event.target.files?.[0])} /></div>
          {preview?.headerError && <p className="hr-error">{preview.headerError}</p>}
          {preview && !preview.headerError && (
            <>
              <p>{ok.length} to import, {preview.rows.filter(row => row.state === 'skip').length} skipped, {preview.rows.filter(row => row.state === 'error').length} with errors.{preview.unknownHeaders.length ? ` Ignored columns: ${preview.unknownHeaders.join(', ')}.` : ''}</p>
              <div className="hr-list">{preview.rows.filter(row => row.state !== 'ok').slice(0, 50).map(row => <div className="hr-card" key={row.line}><div className="hr-row"><b>Line {row.line}: {row.values.name || '(no name)'}</b><Pill tone={row.state === 'error' ? 'bad' : 'mute'}>{row.state}</Pill></div><span className="hr-muted">{row.messages.join('; ')}</span></div>)}</div>
            </>
          )}
          {error && <p className="hr-error">{error}</p>}
        </div>
        <div className="mo-f"><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy || !ok.length} onClick={() => void run()}>Import {ok.length || ''}</button></div>
      </div>
    </div>
  )
}

function OrgNode({ node, children, depth }: { node: Row; children: Map<string, Row[]>; depth: number }) {
  const reports = children.get(node.id) ?? []
  return (
    <li>
      <a className="hr-org-node" href={`#/hr-employees/${node.id}`}><b>{node.name}</b><span className="hr-muted">{node.designation ?? ''}</span></a>
      {reports.length > 0 && depth < 12 && <ul>{reports.map(child => <OrgNode key={child.id} node={child} children={children} depth={depth + 1} />)}</ul>}
    </li>
  )
}

function Directory({ env }: { env: HrEnv }) {
  const live = useEmployees()
  const [query, setQuery] = useState('')
  const [department, setDepartment] = useState('')
  const [status, setStatus] = useState('')
  const [entity, setEntity] = useState('')
  const [view, setView] = useState<'list' | 'org'>('list')
  const [adding, setAdding] = useState(false)
  const [importing, setImporting] = useState(false)
  const rows = live.rows as Row[]
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return rows
      .filter(row => (!department || row.department === department) && (!status || row.status === status) && (!entity || row.entity === entity) && (!needle || `${row.name} ${row.email ?? ''} ${row.designation ?? ''}`.toLowerCase().includes(needle)))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [rows, query, department, status, entity])
  const tree = useMemo(() => {
    const ids = new Set(rows.map(row => row.id))
    const children = new Map<string, Row[]>()
    const roots: Row[] = []
    for (const row of rows) {
      if (row.status === 'exited') continue
      if (row.managerEmpId && ids.has(row.managerEmpId)) children.set(row.managerEmpId, [...(children.get(row.managerEmpId) ?? []), row])
      else roots.push(row)
    }
    return { roots, children }
  }, [rows])
  const managerName = (id?: string) => rows.find(row => row.id === id)?.name ?? ''
  return (
    <div className="hr-page">
      <div className="hr-toolbar">
        <div className="search"><Search size={14} /><input placeholder="Search name, email, designation" value={query} onChange={event => setQuery(event.target.value)} /></div>
        <select value={department} onChange={event => setDepartment(event.target.value)} aria-label="Department"><option value="">All departments</option>{env.settings.departments.map(item => <option key={item.id} value={item.name}>{item.name}</option>)}</select>
        <select value={status} onChange={event => setStatus(event.target.value)} aria-label="Status"><option value="">All statuses</option>{EMPLOYEE_STATUSES.map(item => <option key={item}>{item}</option>)}</select>
        {env.settings.entities.length > 1 && <select value={entity} onChange={event => setEntity(event.target.value)} aria-label="Entity"><option value="">All entities</option>{env.settings.entities.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
        <button className={'btn' + (view === 'org' ? ' pri' : '')} onClick={() => setView(view === 'org' ? 'list' : 'org')}><Network size={14} />Org chart</button>
        {env.isHr && <button className="btn" onClick={() => setImporting(true)}><Upload size={14} />Import CSV</button>}
        {env.isHr && <button className="btn pri" onClick={() => setAdding(true)}><Plus size={14} />Add employee</button>}
      </div>
      {live.error && <p className="hr-error">{live.error}</p>}
      {view === 'org' ? (
        tree.roots.length ? <ul className="hr-org">{tree.roots.map(root => <OrgNode key={root.id} node={root} children={tree.children} depth={0} />)}</ul> : <Empty>No employees yet.</Empty>
      ) : shown.length ? (
        <>
          <table className="tbl hr-table"><thead><tr><th>Name</th><th>Designation</th><th>Department</th><th>Reports to</th><th>Joined</th><th>Status</th></tr></thead>
            <tbody>{shown.map(row => (
              <tr key={row.id} onClick={() => { location.hash = `#/hr-employees/${row.id}` }}>
                <td><b>{row.name}</b><div className="hr-muted">{row.email ?? 'No login'}</div></td><td>{row.designation ?? ''}</td><td>{row.department ?? ''}</td><td>{managerName(row.managerEmpId)}</td><td>{fmtDate(row.joinDate)}</td><td><Pill tone={stateTone(row.status)}>{row.status}</Pill></td>
              </tr>
            ))}</tbody>
          </table>
          <div className="hr-list hr-cards">{shown.map(row => (
            <a className="hr-card" key={row.id} href={`#/hr-employees/${row.id}`}>
              <div className="hr-row"><b>{row.name}</b><Pill tone={stateTone(row.status)}>{row.status}</Pill></div>
              <span className="hr-muted">{[row.designation, row.department].filter(Boolean).join(' - ') || 'No role set'}</span>
              <span className="hr-muted">{row.email ?? 'No login'}</span>
            </a>
          ))}</div>
        </>
      ) : <Empty>{live.loading ? 'Loading…' : rows.length ? 'No employees match these filters.' : 'No employees yet.'}</Empty>}
      {importing && <ImportModal env={env} employees={rows} onClose={() => setImporting(false)} />}
      {adding && <AddModal env={env} employees={rows} onClose={() => setAdding(false)} />}
    </div>
  )
}

export function Employees({ env, param }: { env: HrEnv; param: string }) {
  const [id, tab = 'job'] = param.split('/')
  if (!id) return <Directory env={env} />
  return <EmployeeFile env={env} empId={decodeURIComponent(id)} tab={tab} onTab={next => { location.hash = `#/hr-employees/${id}/${next}` }} />
}
