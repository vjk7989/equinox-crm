import { useCrmSettings } from '../crm/crmSettings'
import { paymentName } from '../../functions/src/crm/listsLib'
import { useState, type ReactNode } from 'react'
import { grossRow, useCollection } from '../crm/receivablesClient'
import { owedPaise, taxContext } from '../../functions/src/crm/taxSnapshot'
import { SkeletonRows } from '../ui/Skeleton'
import { withoutLapsed } from '../../functions/src/crm/demandLib'
import { Check, X, ShieldCheck, Sun, Wallet, Briefcase, Plus, ShieldAlert, Lock, Pencil, Trash2, Clock } from 'lucide-react'
import * as D from '../data'
import { inr, inrShort, fmtDate, fmtDT, fmtStamp } from '../data/util'
import { EmptyState } from '../ui/EmptyState'
import { Chip, TopBar, initials } from '../ui'
import '../styles/pages.css'
import { ConfirmDialog, Dialog } from '../ui/Dialog'
import { StatTile } from '../ui/StatTile'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { removeAllowlistEntry, setAllowlistEntry } from '../auth/allowlist'
import { hrOffboard } from '../hr/api'
import { createStaffUser, deleteStaffUser, resetStaffPassword, setStaffDisabled, type StaffResult } from '../auth/staffAccounts'
import { ADMIN_EMAIL, MIN_PASSWORD, addUser, deleteRole, removeUser, saveRole, setUserRole, setUserStatus, type AccessData, type Directory, type User } from '../auth/directory'
import { pillText, formatTime } from '../auth/SyncNotice'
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

const LOCKED_ADMIN_HINT = "The main admin account can't be changed here"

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
  const [passwordFor, setPasswordFor] = useState<User | null>(null)
  const [deleting, setDeleting] = useState<{ kind: 'role'; role: Role } | { kind: 'user'; user: User } | null>(null)
  const removeRole = (role: Role) => {
    const count = users.filter(user => user.roleId === role.id).length
    if (count) return setNotice(`Cannot delete "${role.label}": ${count} ${count === 1 ? 'user has' : 'users have'} this role. Reassign them first.`)
    setDeleting({ kind: 'role', role })
  }
  const removeUserRow = (user: User) => setDeleting({ kind: 'user', user })
  const confirmDelete = () => {
    const target = deleting
    setDeleting(null)
    if (!target) return
    if (target.kind === 'role') { setNotice(''); onChange(data => deleteRole(data, target.role.id)) }
    else void run([() => deleteStaffUser(target.user.email)], () => onChange(data => removeUser(data, target.user)))
  }
  return (<>
    <TopBar title="Admin Console" icon={<ShieldCheck size={16} />} />
    <div className="pad">
      <div className="kpis stat-grid">{stats.map(s => <StatTile key={s[0]} label={s[0]} value={s[1]} note="workspace total" />)}</div>
      <p className="sync-line">{sync.offline ? pillText(sync) : `Visible to signed-in staff only · last synced ${sync.lastSynced ? formatTime(sync.lastSynced) : 'not yet'}`}</p>
      {notice && <div className="note">{notice}<button className="ico" aria-label="Dismiss" onClick={() => setNotice('')}><X size={14} /></button></div>}
      <div className="panel"><div className="ph"><h3>Users and roles</h3><button className="btn pri" onClick={() => setUserModal(true)}><Plus size={14} />Invite user</button></div>
        <div className="scroll"><table className="tbl small"><thead><tr><th>User</th><th>Email</th><th>Role</th><th>Status</th><th>Employee record</th><th>Last sign-in</th><th>Actions</th></tr></thead>
          <tbody>{users.map(user => {
            const protectedUser = user.email === ADMIN_EMAIL
            const self = user.email === currentEmail
            return <tr key={user.email}><td><span className="av sm">{initials(user.name)}</span> {user.name}</td><td>{user.email}</td><td><Chip v={roleLabel(user.roleId)} /></td><td><Chip v={user.status} /></td><td>{employeeOf(user.email)?.name ?? <span className="muted">No employee record</span>}</td><td>{summary?.lastLogin[user.email] ? fmtStamp(summary.lastLogin[user.email]) : '—'}</td>
              <td className="td-acts"><div className="acts">
                <select className="mini" aria-label={`Change role for ${user.name}`} value={user.roleId} disabled={protectedUser} onChange={e => void run(user.status === 'Deactivated' ? [] : [() => setAllowlistEntry(user.email, e.target.value)], () => onChange(data => setUserRole(data, user, e.target.value)))}>{roles.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}</select>
                <button className="btn" disabled={protectedUser} title={protectedUser ? LOCKED_ADMIN_HINT : user.status === 'Deactivated' ? 'Let this person sign in again' : 'Stop this person signing in'} onClick={() => { const reactivate = user.status === 'Deactivated'; void run([() => setStaffDisabled(user.email, !reactivate), () => (reactivate ? setAllowlistEntry(user.email, user.roleId) : removeAllowlistEntry(user.email))], () => onChange(data => setUserStatus(data, user, reactivate ? 'Active' : 'Deactivated'))) }}>{user.status === 'Deactivated' ? 'Reactivate' : 'Deactivate'}</button>
                <button className="btn" disabled={protectedUser} title={protectedUser ? LOCKED_ADMIN_HINT : undefined} onClick={() => setPasswordFor(user)}>Reset password</button>
                <button className="btn" disabled={protectedUser || self} title={protectedUser ? LOCKED_ADMIN_HINT : self ? 'You cannot offboard your own account' : undefined} onClick={() => setOffboarding(user)}>Offboard</button>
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
    {passwordFor && <PasswordDialog user={passwordFor} onClose={() => setPasswordFor(null)} onSave={tempPassword => { const user = passwordFor; setPasswordFor(null); void run([() => resetStaffPassword(user.email, tempPassword)], () => setNotice(`Temporary password set for ${user.name}. They must change it at next sign-in.`)) }} />}
    {deleting && <ConfirmDialog title={deleting.kind === 'role' ? 'Delete role?' : 'Delete user?'} destructive confirmLabel={deleting.kind === 'role' ? 'Delete role' : 'Delete user'} onConfirm={confirmDelete} onCancel={() => setDeleting(null)}
      body={deleting.kind === 'role' ? <p>Delete the role "{deleting.role.label}"? Nobody has it now; its permission settings are lost.</p> : <p>Delete {deleting.user.name} ({deleting.user.email})? Their sign-in is removed and they lose access immediately.</p>} />}
    {userModal && <UserModal roles={roles} users={users} onClose={() => setUserModal(false)} onSave={({ username, tempPassword, ...user }) => { setUserModal(false); void run([() => createStaffUser({ name: user.name, email: user.email, username, role: user.roleId, tempPassword })], () => onChange(data => addUser(data, user))) }} />}
  </>)
}

// Hash links drive routing, so KPI tiles scroll to their panel instead of navigating.
const jump = (event: { preventDefault: () => void; currentTarget: HTMLElement }) => {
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
    <div className={'pad myday' + (overdueCount ? ' late' : '')}>
      <div className="kpis stat-grid">
        <StatTile href="#md-visits" onClick={jump} label="Visits today" value={visits.length} note="scheduled" />
        <StatTile href="#md-tasks" onClick={jump} label="Tasks today" value={tasks.length} note="open" />
        <StatTile href="#md-new" onClick={jump} label="New leads" value={newLeads.length} note="assigned today" />
        <StatTile href="#md-overdue" onClick={jump} tone={overdueCount ? 'bad' : undefined} label={<>{overdueCount > 0 && <Clock size={12} aria-hidden="true" />} Overdue</>} value={overdueCount} note="callbacks and follow-ups" />
      </div>
      <div className="grid2">
        <div className="panel" id="md-visits"><h3>Today's site visits</h3>
          {visits.length ? visits.map(v => leadRow(v.leadId, v.id, <><span className="muted">{fmtDT(v.when)}</span><div><b>{v.lead}</b><small>{v.project}</small></div><Chip v={v.status} /></>)) : <div className="muted">No visits scheduled today. <a href="#/leads">See all leads</a></div>}</div>
        <div className="panel" id="md-tasks"><h3>Today's tasks</h3>
          {tasks.length ? tasks.map(t => leadRow(t.leadId, t.id, <><span className="muted">{fmtDT(t.start)}</span><div><b>{t.title}</b><small>{t.lead}</small></div></>)) : <div className="muted">No tasks today. <a href="#/tasks">See all tasks</a></div>}</div>
      </div>
      <div className="grid2">
        <div className="panel" id="md-new"><h3>New leads</h3>
          {newLeads.length ? newLeads.map(l => <a className="mem" key={l.id} href={'#/leads/' + encodeURIComponent(l.id)}><div><b>{l.name}</b><small>{l.source}</small></div></a>) : <div className="muted">No new leads today. <a href="#/leads">See all leads</a></div>}</div>
        <div className="panel" id="md-overdue"><h3>Overdue callbacks and follow-ups</h3>
          {overdueCount ? <>
            {overdueTasks.map(t => leadRow(t.leadId, t.id, <><span className="muted">{fmtDT(t.start)}</span><div><b>{t.title}</b><small>{t.lead}</small></div></>))}
            {overdueLeads.map(l => <a className="mem" key={l.id} href={'#/leads/' + encodeURIComponent(l.id)}><span className="muted">{fmtDate(l.followUpDate)}</span><div><b>{l.name}</b><small>Follow-up due</small></div></a>)}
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
  const bookings = useCollection('crm_bookings', 'all', () => [])
  const settings = useCrmSettings()
  const { chargeTypes } = settings.lists
  const tax = taxContext(settings)
  const today = istToday()
  // What is still owed, GST included, on live bookings; overdue goes by the date and the balance, not the stored status.
  const payments = store.payments as D.Payment[]
  const open = withoutLapsed(payments, bookings.rows).map(p => ({ ...p, owed: owedPaise(p, tax.finance, tax.taxableCharges) / 100 })).filter(p => p.owed > 0)
  const overdue = open.filter(p => p.due && p.due.slice(0, 10) < today).sort((a, b) => a.due.localeCompare(b.due))
  const coming = open.filter(p => !overdue.includes(p))
  const total = (rows: typeof open) => Math.round(rows.reduce((s, p) => s + p.owed * 100, 0)) / 100
  const daysLate = (due: string) => Math.max(0, Math.round((Date.parse(today) - Date.parse(due)) / 86_400_000)) || 0
  const overdueTotal = total(overdue)
  // Money received counts on every booking, cancelled ones included.
  const collected = payments.reduce((s, p) => s + grossRow(p, tax).received, 0) / 100
  const cards = [['Collected', inr(collected), 'received to date, including GST'], ['Due', inr(total(coming)), `${coming.length} upcoming milestones, including GST`], ['Overdue', inr(overdueTotal), `${overdue.length} milestones past due, including GST`]]
  // Nothing owed is shown until the cancelled bookings are known.
  if (bookings.loading) return <><TopBar title="Collections Overview" icon={<Wallet size={16} />} /><div className="pad"><SkeletonRows /></div></>
  return (<>
    <TopBar title="Collections Overview" icon={<Wallet size={16} />}><button className="btn" onClick={onOpenCollections}>All collections</button></TopBar>
    <div className="pad">
      {bookings.failed && <Banner tone="warn">Cancelled bookings could not be checked, so Due and Overdue may include money nobody owes.</Banner>}
      <div className="kpis stat-grid">{cards.map(c => <StatTile key={c[0]} label={c[0]} value={c[1]} note={c[2]} />)}</div>
      <div className="panel"><h3>Overdue payments</h3>
        <div className="co-table"><div className="scroll"><table className="tbl small"><thead><tr><th>Customer</th><th>Booking</th><th>Milestone</th><th>Due date</th><th>Owed, incl. GST</th></tr></thead>
          <tbody>{overdue.map(p => <tr key={p.id}><td>{p.customer}</td><td>{p.booking}</td><td><Chip v={paymentName(p, chargeTypes)} /></td><td>{fmtDate(p.due)}</td><td className="num">{inr(p.owed)}</td></tr>)}</tbody></table></div></div>
        {overdue.length > 0 && <div className="co-cards">
          {overdue.map(p => <button type="button" className="mem co-card" key={p.id} onClick={onOpenCollections}><div><b>{p.customer}</b><small>{paymentName(p, chargeTypes)} · {p.booking}</small></div><span className="co-amt"><b>{inr(p.owed)}</b><small>{daysLate(p.due)} {daysLate(p.due) === 1 ? 'day' : 'days'} overdue</small></span></button>)}
          <div className="mem co-total"><div><b>Total overdue</b></div><span className="co-amt"><b>{inr(overdueTotal)}</b></span></div>
        </div>}
        {!overdue.length && <EmptyState message="Nothing overdue." />}</div>
    </div>
  </>)
}

function PasswordDialog({ user, onClose, onSave }: { user: User; onClose: () => void; onSave: (password: string) => void }) {
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  const [tried, setTried] = useState(false)
  const blank = value.length > 0 && !value.trim()
  const short = value.length < MIN_PASSWORD || blank
  const save = () => { setTried(true); if (!short) onSave(value) }
  return (
    <Dialog title={`Temporary password for ${user.name}`} onClose={onClose} footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn pri" onClick={save}>Set password</button></>}>
      <label className="in"><span>Temporary password</span><input type={shown ? 'text' : 'password'} autoComplete="new-password" value={value} aria-invalid={tried && short} onChange={event => setValue(event.target.value)} /></label>
      <label><input type="checkbox" checked={shown} onChange={event => setShown(event.target.checked)} /> Show password</label>
      {tried && blank && <small className="err" role="alert">Password can't be blank</small>}
      <small className={tried && short ? 'err' : 'muted'}>At least {MIN_PASSWORD} characters. They must change it at next sign-in.</small>
    </Dialog>
  )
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
    <Dialog title={`Offboard ${user.name}`} onClose={onClose} busy={busy} dirty={false}
      footer={requestClose => <><Button disabled={busy} onClick={requestClose}>Cancel</Button><Button variant="danger" busy={busy} busyLabel="Offboarding…" onClick={() => void confirmOffboard()}>Offboard</Button></>}>
      <p className="muted">Sign-in is switched off immediately and their access is removed.</p>
      <label className="in"><span>Reassign their open leads and visits to</span>
        <select value={reassignTo} onChange={event => setReassignTo(event.target.value)}><option value="">Their manager (default)</option>{options.map(item => <option key={item.email} value={item.name}>{item.name}</option>)}</select>
      </label>
      {error && <Banner tone="bad">{error}</Banner>}
    </Dialog>
  )
}
