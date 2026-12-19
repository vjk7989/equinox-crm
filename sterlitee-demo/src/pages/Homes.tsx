import { useState, type ReactNode } from 'react'
import { Check, X, ShieldCheck, Sun, Wallet, Briefcase, Plus, ShieldAlert, Lock, Pencil, Trash2 } from 'lucide-react'
import * as D from '../data'
import { inr, inrShort, fmtDate, fmtDT, fmtStamp } from '../data/util'
import { Chip, TopBar, initials } from '../ui'
import { removeAllowlistEntry, setAllowlistEntry } from '../auth/allowlist'
import { hrOffboard } from '../hr/api'
import { createStaffUser, deleteStaffUser, resetStaffPassword, setStaffDisabled, type StaffResult } from '../auth/staffAccounts'
import { ADMIN_EMAIL, MIN_PASSWORD, addUser, deleteRole, removeUser, saveRole, setUserRole, setUserStatus, type AccessData, type Directory, type User } from '../auth/directory'
import { offlineText, formatTime } from '../auth/SyncNotice'
import type { SyncStatus } from '../auth/useSharedDocuments'
import { RoleModal, UserModal } from './AccessModals'
import { useEmployees } from '../hr/store'
import { istToday, myDayItems } from './myDay'
import { useSignInSummary } from './SignInActivity'
import { useCrm } from '../crm/context'
import { StatusChip } from '../crm/StatusSelect'
import { isBookedValue, resolveStatus } from '../crm/leadStatuses'
import { MODULES, PAGE_LABELS, canCreate, canView, scopeRows, type Role } from '../auth/roles'

type Row = Record<string, any>
type Store = Record<string, Row[]>

export function AdminConsole({ store, directory, currentEmail, onChange, sync }: { store: Store; directory: Directory; currentEmail: string; onChange: (update: (data: AccessData) => AccessData) => void; sync: SyncStatus }) {
  const [roleModal, setRoleModal] = useState<{ editing: Role | null } | null>(null)
  const [userModal, setUserModal] = useState(false)
  const [offboarding, setOffboarding] = useState<User | null>(null)
  const [notice, setNotice] = useState('')
  const { roles, users } = directory
  const { summary } = useSignInSummary()
  const { rows: employees } = useEmployees()
  const employeeOf = (email: string) => employees.find(item => item.email?.toLowerCase() === email.toLowerCase())
  const stats = [['Users', users.length], ['Roles', roles.length], ['Leads', store.leads.length], ['Deals', store.deals.length], ['Units', store.inventory.length]]
  const roleLabel = (id: string) => roles.find(role => role.id === id)?.label ?? id
  // The invite list gates sign-in, so every step must succeed before the directory changes.
  const run = async (steps: Array<() => Promise<boolean | StaffResult>>, apply: () => void) => {
    setNotice('')
    for (const step of steps) {
      const result = await step()
      const error = typeof result === 'boolean' ? (result ? '' : 'Could not update the invite list. Check you are an admin and try again.') : result.ok ? '' : result.error
      if (error) return setNotice(error)
    }
    apply()
  }
  const resetPassword = (user: User) => {
    const tempPassword = prompt(`Temporary password for ${user.name} (at least ${MIN_PASSWORD} characters)`)
    if (tempPassword === null) return
    if (tempPassword.length < MIN_PASSWORD) return setNotice(`Password must be at least ${MIN_PASSWORD} characters.`)
    void run([() => resetStaffPassword(user.email, tempPassword)], () => setNotice(`Temporary password set for ${user.name}. They must change it at next sign-in.`))
  }
  const removeRole = (role: Role) => {
    const count = users.filter(user => user.roleId === role.id).length
    if (count) return setNotice(`Cannot delete "${role.label}": ${count} ${count === 1 ? 'user has' : 'users have'} this role. Reassign them first.`)
    if (!confirm(`Delete role "${role.label}"?`)) return
    setNotice('')
    onChange(data => deleteRole(data, role.id))
  }
  const removeUserRow = (user: User) => {
    if (!confirm(`Delete ${user.name}?`)) return
    void run([() => deleteStaffUser(user.email)], () => onChange(data => removeUser(data, user)))
  }
  return (<>
    <TopBar title="Admin Console" icon={<ShieldCheck size={16} />} />
    <div className="pad">
      <div className="kpis">{stats.map(s => <div className="kpi" key={s[0]}><small>{s[0]}</small><b>{s[1]}</b><span>workspace total</span></div>)}</div>
      <p className="sync-line">{sync.offline ? offlineText() : `Visible to signed-in staff only · last synced ${sync.lastSynced ? formatTime(sync.lastSynced) : 'not yet'}`}</p>
      {notice && <div className="note">{notice}<button className="ico" onClick={() => setNotice('')}><X size={14} /></button></div>}
      <div className="panel"><div className="ph"><h3>Users and roles</h3><button className="btn pri" onClick={() => setUserModal(true)}><Plus size={14} />Invite user</button></div>
        <div className="scroll"><table className="tbl small"><thead><tr><th>User</th><th>Email</th><th>Role</th><th>Status</th><th>Employee record</th><th>Last sign-in</th><th>Actions</th></tr></thead>
          <tbody>{users.map(user => {
            const protectedUser = user.email === ADMIN_EMAIL
            const self = user.email === currentEmail
            return <tr key={user.email}><td><span className="av sm">{initials(user.name)}</span> {user.name}</td><td>{user.email}</td><td><Chip v={roleLabel(user.roleId)} /></td><td><Chip v={user.status} /></td><td>{employeeOf(user.email)?.name ?? <span className="muted">No employee record</span>}</td><td>{summary?.lastLogin[user.email] ? fmtStamp(summary.lastLogin[user.email]) : '—'}</td>
              <td className="td-acts"><div className="acts">
                <select className="mini" aria-label={`Change role for ${user.name}`} value={user.roleId} disabled={protectedUser} onChange={e => void run(user.status === 'Deactivated' ? [] : [() => setAllowlistEntry(user.email, e.target.value)], () => onChange(data => setUserRole(data, user, e.target.value)))}>{roles.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}</select>
                <button className="btn" disabled={protectedUser} onClick={() => { const reactivate = user.status === 'Deactivated'; void run([() => setStaffDisabled(user.email, !reactivate), () => (reactivate ? setAllowlistEntry(user.email, user.roleId) : removeAllowlistEntry(user.email))], () => onChange(data => setUserStatus(data, user, reactivate ? 'Active' : 'Deactivated'))) }}>{user.status === 'Deactivated' ? 'Reactivate' : 'Deactivate'}</button>
                <button className="btn" disabled={protectedUser} onClick={() => resetPassword(user)}>Reset password</button>
                <button className="btn" disabled={protectedUser || self} onClick={() => setOffboarding(user)}>Offboard</button>
                <button className="ico" aria-label={`Delete ${user.name}`} title={protectedUser ? 'The primary admin cannot be deleted' : self ? 'You cannot delete your own account' : 'Delete user'} disabled={protectedUser || self} onClick={() => removeUserRow(user)}><Trash2 size={14} /></button>
              </div></td></tr>
          })}</tbody></table></div></div>
      <div className="panel"><div className="ph"><h3>Permission matrix</h3><button className="btn pri" onClick={() => setRoleModal({ editing: null })}><Plus size={14} />New role</button></div>
        <div className="scroll"><table className="tbl small matrix"><thead><tr><th>Role</th>{MODULES.map(m => <th key={m}>{PAGE_LABELS[m]}</th>)}<th>Actions</th></tr></thead>
          <tbody>{roles.map(role => <tr key={role.id}><td><Chip v={role.label} />{role.ownOnly && <small className="own">Own records only</small>}</td>{MODULES.map(m => <td key={m} className="mx">{canView(role, m) ? <><Check size={15} className="yes" /><small>{canCreate(role, m) ? 'Edit' : 'View'}</small></> : <X size={15} className="no" />}</td>)}
            <td className="mx">{role.builtIn
              ? <span title={role.id === 'admin' ? 'Admin cannot be edited or deleted' : 'Built-in role is read-only'}><Lock size={14} className="lock" /></span>
              : <div className="acts"><button className="ico" aria-label={`Edit ${role.label}`} title="Edit role" onClick={() => setRoleModal({ editing: role })}><Pencil size={14} /></button><button className="ico" aria-label={`Delete ${role.label}`} title="Delete role" onClick={() => removeRole(role)}><Trash2 size={14} /></button></div>}</td></tr>)}</tbody></table></div></div>
    </div>
    {roleModal && <RoleModal roles={roles} editing={roleModal.editing} onClose={() => setRoleModal(null)} onSave={role => { onChange(data => saveRole(data, role)); setRoleModal(null) }} />}
    {offboarding && <OffboardModal user={offboarding} users={users} onClose={() => setOffboarding(null)} onDone={message => { setOffboarding(null); setNotice(message) }} />}
    {userModal && <UserModal roles={roles} users={users} onClose={() => setUserModal(false)} onSave={({ username, tempPassword, ...user }) => { setUserModal(false); void run([() => createStaffUser({ name: user.name, email: user.email, username, role: user.roleId, tempPassword })], () => onChange(data => addUser(data, user))) }} />}
  </>)
}

// Hash links drive routing, so KPI tiles scroll to their panel instead of navigating.
const jump = (event: { preventDefault: () => void; currentTarget: HTMLAnchorElement }) => {
  event.preventDefault()
  document.getElementById(event.currentTarget.getAttribute('href')!.slice(1))?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}
const leadRow = (leadId: unknown, key: string, body: ReactNode) => leadId
  ? <a className="mem" key={key} href={'#/leads/' + encodeURIComponent(String(leadId))}>{body}</a>
  : <div className="mem" key={key}>{body}</div>

export function MyDay({ store, role }: { store: Store; role: Role }) {
  const { statuses } = useCrm()
  const TODAY = istToday()
  const { visits, tasks, newLeads, overdueTasks, overdueLeads, leads } = myDayItems(store, role.person, statuses, TODAY)
  const overdueCount = overdueTasks.length + overdueLeads.length
  return (<>
    <TopBar title="My Day" icon={<Sun size={16} />}><span className="muted">{fmtDate(TODAY)}</span></TopBar>
    <div className="pad myday">
      <div className="kpis">
        <a className="kpi" href="#md-visits" onClick={jump}><small>Visits today</small><b>{visits.length}</b><span>scheduled</span></a>
        <a className="kpi" href="#md-tasks" onClick={jump}><small>Tasks today</small><b>{tasks.length}</b><span>open</span></a>
        <a className="kpi" href="#md-new" onClick={jump}><small>New leads</small><b>{newLeads.length}</b><span>assigned today</span></a>
        <a className="kpi" href="#md-overdue" onClick={jump}><small>Overdue</small><b>{overdueCount}</b><span>callbacks and follow-ups</span></a>
      </div>
      <div className="grid2">
        <div className="panel" id="md-visits"><h3>Today's site visits</h3>
          {visits.length ? visits.map(v => leadRow(v.leadId, v.id, <><div><b>{v.lead}</b><small>{v.project}</small></div><span className="muted">{fmtDT(v.when)}</span><Chip v={v.status} /></>)) : <div className="muted">No visits scheduled today.</div>}</div>
        <div className="panel" id="md-tasks"><h3>Today's tasks</h3>
          {tasks.length ? tasks.map(t => leadRow(t.leadId, t.id, <><div><b>{t.title}</b><small>{t.lead}</small></div><span className="muted">{fmtDT(t.start)}</span></>)) : <div className="muted">No tasks today.</div>}</div>
      </div>
      <div className="grid2">
        <div className="panel" id="md-new"><h3>New leads</h3>
          {newLeads.length ? newLeads.map(l => <a className="mem" key={l.id} href={'#/leads/' + encodeURIComponent(l.id)}><div><b>{l.name}</b><small>{l.source}</small></div></a>) : <div className="muted">No new leads today.</div>}</div>
        <div className="panel" id="md-overdue"><h3>Overdue callbacks and follow-ups</h3>
          {overdueCount ? <>
            {overdueTasks.map(t => leadRow(t.leadId, t.id, <><div><b>{t.title}</b><small>{t.lead}</small></div><span className="muted">{fmtDT(t.start)}</span></>))}
            {overdueLeads.map(l => <a className="mem" key={l.id} href={'#/leads/' + encodeURIComponent(l.id)}><div><b>{l.name}</b><small>Follow-up due</small></div><span className="muted">{fmtDate(l.followUpDate)}</span></a>)}
          </> : <div className="muted">All caught up.</div>}</div>
      </div>
      <div className="grid2">
        <div className="panel"><h3>My leads pipeline</h3>
          {statuses.map(s => { const n = leads.filter(l => resolveStatus(l.status, statuses).id === s.id).length; return <div className="fun" key={s.id}><span className="fun-w"><Chip v={s.label} color={s.color} /></span><div><i style={{ width: leads.length ? n / leads.length * 100 + '%' : 0 }} /></div><b>{n}</b></div> })}</div>
      </div>
    </div>
  </>)
}

export function CollectionsOverview({ store, onOpenCollections }: { store: Store; onOpenCollections: () => void }) {
  const sum = (status: string, key: 'amount' | 'paid') => store.payments.filter(p => p.status === status).reduce((s, p) => s + p[key], 0)
  const overdue = store.payments.filter(p => p.status === 'Overdue').sort((a, b) => a.due.localeCompare(b.due))
  const cards = [['Collected', inr(sum('Paid', 'paid')), 'received to date'], ['Due', inr(sum('Due', 'amount')), `${store.payments.filter(p => p.status === 'Due').length} upcoming milestones`], ['Overdue', inr(sum('Overdue', 'amount')), `${overdue.length} milestones past due`]]
  return (<>
    <TopBar title="Collections Overview" icon={<Wallet size={16} />}><button className="btn" onClick={onOpenCollections}>All collections</button></TopBar>
    <div className="pad">
      <div className="kpis">{cards.map(c => <div className="kpi" key={c[0]}><small>{c[0]}</small><b>{c[1]}</b><span>{c[2]}</span></div>)}</div>
      <div className="panel"><h3>Overdue payments</h3>
        <div className="scroll"><table className="tbl small"><thead><tr><th>Customer</th><th>Booking</th><th>Milestone</th><th>Due date</th><th>Amount</th></tr></thead>
          <tbody>{overdue.map(p => <tr key={p.id}><td>{p.customer}</td><td>{p.booking}</td><td><Chip v={p.milestone} /></td><td>{fmtDate(p.due)}</td><td className="num">{inr(p.amount)}</td></tr>)}</tbody></table></div>
        {!overdue.length && <div className="empty">Nothing overdue.</div>}</div>
    </div>
  </>)
}

export function AccessDenied({ homeLabel, onHome }: { homeLabel: string; onHome: () => void }) {
  return (
    <div className="denied">
      <ShieldAlert size={40} />
      <h2>Access denied</h2>
      <p className="muted">Your role does not have permission to view this page.</p>
      <button className="btn pri" onClick={onHome}>Back to {homeLabel}</button>
    </div>
  )
}

// Offboarding revokes access, deactivates the login and can hand the leaving person's open leads and visits to someone else.
function OffboardModal({ user, users, onClose, onDone }: { user: User; users: User[]; onClose: () => void; onDone: (message: string) => void }) {
  const [reassignTo, setReassignTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const options = users.filter(item => item.email.toLowerCase() !== user.email.toLowerCase() && item.status !== 'Deactivated')
  const confirmOffboard = async () => {
    setBusy(true)
    setError('')
    const result = await hrOffboard({ email: user.email, ...(reassignTo ? { reassignTo } : {}) })
    if (!result.ok) {
      setBusy(false)
      return setError(result.error)
    }
    onDone(`${user.name} has been offboarded.`)
  }
  return (
    <div className="ov" onMouseDown={busy ? undefined : onClose}>
      <div className="modal" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h"><span style={{ flex: 1 }}>Offboard {user.name}</span><button className="ico" disabled={busy} onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <p className="muted">Sign-in is switched off immediately and their access is removed.</p>
          <label className="in"><span>Reassign their open leads and visits to</span>
            <select value={reassignTo} onChange={event => setReassignTo(event.target.value)}><option value="">Their manager (default)</option>{options.map(item => <option key={item.email} value={item.name}>{item.name}</option>)}</select>
          </label>
          {error && <em className="err">{error}</em>}
        </div>
        <div className="mo-f"><button className="btn" disabled={busy} onClick={onClose}>Cancel</button><button className="btn pri" disabled={busy} onClick={() => void confirmOffboard()}>Offboard</button></div>
      </div>
    </div>
  )
}
