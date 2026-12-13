import { useMemo, useRef, useState, useEffect, type ReactNode } from 'react'
import { LayoutDashboard, Users, Handshake, Building2, CalendarCheck, Briefcase, Wallet, CheckSquare, UserCog, Settings as SettingsIcon, Search, Plus, X, ArrowUp, ArrowDown, Filter, ArrowUpDown, LayoutGrid, Table2, ChevronDown, ChevronUp, LogOut, ShieldCheck, Sun, Trash2, FileText, Tags, BadgeCheck, ClipboardCheck } from 'lucide-react'
import * as D from './data'
import { inr, inrShort, fmtDate, fmtDT, fromInput, toInputDate, toInputDateTime, validEmail, validPhone } from './data/util'
import { Chip, TopBar, Logo, initials } from './ui'
import { Login } from './auth/Login'
import { PAGE_LABELS, ROLES, canCreate, canView, isPageId, scopeRows, seesAllRecords, type PageId, type Role } from './auth/roles'
import { buildDirectory, findUser, readSession, roleForUser, writeSession, type User } from './auth/directory'
import { logEvent } from './auth/activityLog'
import { useSharedDocuments } from './auth/useSharedDocuments'
import { RECORD_IDS, RECORD_STORES, isRecordId } from './data/records'
import { SyncNotice } from './auth/SyncNotice'
import { CrmContext, useCrm, type CrmValue } from './crm/context'
import { CommitInput } from './crm/fields'
import { StatusChip, StatusSelect } from './crm/StatusSelect'
import { RecordDrawer } from './crm/RecordDrawer'
import { StatusChangeModal } from './crm/StatusChangeModal'
import { RECORD_CONFIGS, isRecordModule } from './crm/recordConfig'
import { applyStageChange, applyStatusChange } from './crm/statusFlow'
import { announceRecordAdded } from './crm/whatsappTriggers'
import { useWhatsAppReminders } from './crm/useWhatsAppReminders'
import { buildGroups, orderStatuses, groupNames, resolveStatus, DEFAULT_STATUS_ID } from './crm/leadStatuses'
import { RecordPage } from './pages/RecordPage'
import { LeadStatuses } from './pages/LeadStatuses'
import { Templates } from './pages/Templates'
import { AppearanceSettings, ModeSwitch, WorkspaceSettings } from './pages/Appearance'
import { applyAppearance, useColorMode, type AppearanceDoc, type ColorMode } from './theme'
import { AccessDenied, AdminConsole, CollectionsOverview, MyDay, PartnerPortal } from './pages/Homes'
import { CpEmpanelment } from './pages/CpEmpanelment'
import { LeadRegistrations } from './pages/LeadRegistrations'
import { PartnerLinks } from './pages/PartnerChannelPanels'
import { ChannelPartnersContext } from './crm/channelPartnerContext'
import { buildChannelPartnersValue } from './crm/channelPartnerActions'
import { EMPANELMENTS_STORE, partnersWithEmpanelled } from './crm/channelPartners'

type Row = Record<string, any>
type RowActions = { add: (row: Row) => void; patch: (id: string, changes: Row) => void; remove: (id: string) => void }
type Col = { key: string; label: string; w?: number; kind?: 'chip' | 'status' | 'money' | 'date' | 'datetime' | 'text' | 'num' | 'phone'; fmt?: (v: any, row: Row) => string }
type Field = { key: string; label: string; type?: 'text' | 'number' | 'select' | 'date' | 'datetime' | 'leadStatus'; options?: readonly string[]; def?: any }
interface Cfg { id: string; label: string; singular: string; kind: string; cols: Col[]; statusKey?: string; statusOpts?: readonly string[]; fields: Field[]; titleKey: string; prefix: string; seed: Row[] }

const sel = (key: string, label: string, options: readonly string[]): Field => ({ key, label, type: 'select', options })
const txt = (key: string, label: string): Field => ({ key, label })
const num = (key: string, label: string): Field => ({ key, label, type: 'number' })
const when = (key: string, label: string, type: 'date' | 'datetime'): Field => ({ key, label, type })
const EN = D.EXECS.map(e => e.name)
const newId = (prefix: string) => prefix + (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Date.now().toString(36) + Math.random().toString(36).slice(2, 8))

const CFGS: Cfg[] = [
  { id: 'leads', label: 'Leads', singular: 'Lead', kind: 'lead', prefix: 'L-', titleKey: 'name', seed: D.leads, statusKey: 'status', statusOpts: D.LEAD_STATUS,
    cols: [{ key: 'name', label: 'Name', w: 170 }, { key: 'phone', label: 'Phone', w: 140, kind: 'phone' }, { key: 'email', label: 'Email', w: 220 }, { key: 'source', label: 'Source', w: 130, kind: 'chip' }, { key: 'partner', label: 'Channel partner', w: 190 }, { key: 'budget', label: 'Budget', w: 100, kind: 'money' }, { key: 'config', label: 'Config', w: 90, kind: 'chip' }, { key: 'project', label: 'Project', w: 170 }, { key: 'status', label: 'Status', w: 160, kind: 'status' }, { key: 'exec', label: 'Assigned to', w: 130 }, { key: 'city', label: 'City', w: 100 }, { key: 'created', label: 'Created', w: 110, kind: 'date' }],
    fields: [txt('name', 'Name'), txt('phone', 'Phone'), txt('email', 'Email'), sel('source', 'Source', D.SOURCES), num('budget', 'Budget (₹)'), sel('config', 'Config', D.CONFIGS), sel('project', 'Project', D.PROJECTS), { key: 'status', label: 'Status', type: 'leadStatus' }, sel('exec', 'Assigned to', EN), txt('city', 'City')] },
  { id: 'inventory', label: 'Inventory', singular: 'Unit', kind: 'unit', prefix: 'U-', titleKey: 'unitNo', seed: D.units, statusKey: 'status', statusOpts: ['Available', 'Blocked', 'Booked', 'Sold'],
    cols: [{ key: 'project', label: 'Project', w: 170 }, { key: 'tower', label: 'Tower', w: 90 }, { key: 'floor', label: 'Floor', w: 60, kind: 'num' }, { key: 'unitNo', label: 'Unit', w: 80 }, { key: 'config', label: 'Config', w: 90, kind: 'chip' }, { key: 'carpet', label: 'Carpet (sq ft)', w: 110, kind: 'num' }, { key: 'sba', label: 'Super built-up', w: 120, kind: 'num' }, { key: 'facing', label: 'Facing', w: 100 }, { key: 'price', label: 'Price', w: 150, kind: 'money', fmt: v => inr(v) }, { key: 'rate', label: 'Rate/sq ft', w: 100, kind: 'num', fmt: v => inr(v) }, { key: 'status', label: 'Status', w: 110, kind: 'chip' }, { key: 'rera', label: 'RERA no.', w: 130 }],
    fields: [sel('project', 'Project', D.PROJECTS), txt('tower', 'Tower'), num('floor', 'Floor'), txt('unitNo', 'Unit no.'), txt('config', 'Config'), num('carpet', 'Carpet area (sq ft)'), num('sba', 'Super built-up (sq ft)'), txt('facing', 'Facing'), num('price', 'Price (₹)'), sel('status', 'Status', ['Available', 'Blocked', 'Booked', 'Sold'])] },
  { id: 'visits', label: 'Site Visits', singular: 'Site Visit', kind: 'visit', prefix: 'V-', titleKey: 'lead', seed: D.visits, statusKey: 'status', statusOpts: D.VISIT_STATUS,
    cols: [{ key: 'when', label: 'Date & time', w: 180, kind: 'datetime' }, { key: 'lead', label: 'Lead', w: 170 }, { key: 'project', label: 'Project', w: 170 }, { key: 'exec', label: 'Sales exec', w: 130 }, { key: 'status', label: 'Status', w: 120, kind: 'chip' }, { key: 'feedback', label: 'Feedback', w: 380 }],
    fields: [txt('lead', 'Lead'), sel('project', 'Project', D.PROJECTS), when('when', 'Date & time', 'datetime'), sel('exec', 'Sales exec', EN), sel('status', 'Status', D.VISIT_STATUS), txt('feedback', 'Feedback')] },
  { id: 'partners', label: 'Channel Partners', singular: 'Partner', kind: 'partner', prefix: 'CP-', titleKey: 'firm', seed: D.partners,
    cols: [{ key: 'firm', label: 'Firm', w: 220 }, { key: 'contact', label: 'Contact', w: 160 }, { key: 'rera', label: 'RERA agent reg. no.', w: 160 }, { key: 'city', label: 'City', w: 110 }, { key: 'leads', label: 'Leads sourced', w: 110, kind: 'num' }, { key: 'bookings', label: 'Bookings', w: 90, kind: 'num' }, { key: 'commission', label: 'Commission', w: 100, kind: 'num', fmt: v => v + '%' }],
    fields: [txt('firm', 'Firm name'), txt('contact', 'Contact'), txt('rera', 'RERA agent reg. no.'), txt('city', 'City'), num('commission', 'Commission %')] },
  { id: 'payments', label: 'Collections', singular: 'Payment', kind: 'payment', prefix: 'PM-', titleKey: 'customer', seed: D.payments, statusKey: 'status', statusOpts: D.PAYMENT_STATUS,
    cols: [{ key: 'booking', label: 'Booking', w: 260 }, { key: 'customer', label: 'Customer', w: 160 }, { key: 'milestone', label: 'Milestone', w: 130, kind: 'chip' }, { key: 'due', label: 'Due date', w: 110, kind: 'date' }, { key: 'amount', label: 'Amount', w: 130, kind: 'money', fmt: v => inr(v) }, { key: 'paid', label: 'Paid', w: 130, kind: 'money', fmt: v => inr(v) }, { key: 'status', label: 'Status', w: 100, kind: 'chip' }, { key: 'paidOn', label: 'Paid on', w: 110, kind: 'date' }, { key: 'mode', label: 'Mode', w: 80 }],
    fields: [txt('booking', 'Booking'), txt('customer', 'Customer'), sel('milestone', 'Milestone', D.MILESTONES), when('due', 'Due date', 'date'), num('amount', 'Amount (₹)')] },
]
const DEALS: Cfg = { id: 'deals', label: 'Deals', singular: 'Deal', kind: 'deal', prefix: 'D-', titleKey: 'customer', seed: D.deals, statusKey: 'stage', statusOpts: D.DEAL_STAGES,
  cols: [{ key: 'id', label: 'Deal', w: 80 }, { key: 'customer', label: 'Customer', w: 170 }, { key: 'phone', label: 'Phone', w: 140, kind: 'phone' }, { key: 'email', label: 'Email', w: 220 }, { key: 'unit', label: 'Unit', w: 210 }, { key: 'project', label: 'Project', w: 170 }, { key: 'value', label: 'Value', w: 130, kind: 'money', fmt: v => inrShort(v) }, { key: 'stage', label: 'Stage', w: 130, kind: 'chip' }, { key: 'exec', label: 'Exec', w: 130 }, { key: 'created', label: 'Created', w: 110, kind: 'date' }],
  fields: [txt('customer', 'Customer'), txt('phone', 'Phone (optional)'), txt('email', 'Email (optional)'), txt('unit', 'Unit'), sel('project', 'Project', D.PROJECTS), num('value', 'Value (₹)'), sel('stage', 'Stage', D.DEAL_STAGES), sel('exec', 'Exec', EN)] }

function show(c: Col, row: Row) {
  const v = row[c.key]
  if (v === undefined || v === '') return '—'
  if (c.fmt) return c.fmt(v, row)
  if (c.kind === 'money') return inrShort(v)
  if (c.kind === 'date') return fmtDate(v)
  if (c.kind === 'datetime') return fmtDT(v)
  return String(v ?? '')
}
function cell(c: Col, row: Row) {
  if (c.kind === 'chip') return <Chip v={String(row[c.key])} />
  if (c.kind === 'status') return <StatusChip value={row[c.key]} />
  return <span className={c.kind === 'num' || c.kind === 'money' ? 'num' : ''}>{show(c, row)}</span>
}
const NAV: { id: PageId; label: string; icon: typeof Users }[] = [
  { id: 'admin-console', label: 'Admin Console', icon: ShieldCheck },
  { id: 'my-day', label: 'My Day', icon: Sun },
  { id: 'collections-overview', label: 'Collections Overview', icon: Wallet },
  { id: 'partner-portal', label: 'Partner Portal', icon: Briefcase },
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'leads', label: 'Leads', icon: Users },
  { id: 'deals', label: 'Deals', icon: Handshake },
  { id: 'inventory', label: 'Inventory', icon: Building2 },
  { id: 'visits', label: 'Site Visits', icon: CalendarCheck },
  { id: 'partners', label: 'Channel Partners', icon: Briefcase },
  { id: 'cp-empanelment', label: 'CP Empanelment', icon: BadgeCheck },
  { id: 'lead-registrations', label: 'Lead Registrations', icon: ClipboardCheck },
  { id: 'payments', label: 'Collections', icon: Wallet },
  { id: 'tasks', label: 'Tasks', icon: CheckSquare },
  { id: 'team', label: 'Sales Team', icon: UserCog },
  { id: 'templates', label: 'Templates', icon: FileText },
  { id: 'lead-statuses', label: 'Statuses & stages', icon: Tags },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
]

function useHash() {
  const get = () => location.hash.replace(/^#\/?/, '')
  const [h, setH] = useState(get)
  useEffect(() => { const f = () => setH(get()); window.addEventListener('hashchange', f); return () => window.removeEventListener('hashchange', f) }, [])
  return h
}

const go = (page: string) => { location.hash = '#/' + page }

export default function App() {
  const hash = useHash()
  const { data: documents, update: updateDocument, reset: resetDocuments, status: syncStatus, toast, notify } = useSharedDocuments()
  const accessData = documents.access
  const [sessionEmail, setSessionEmail] = useState<string | null>(readSession)
  const [menu, setMenu] = useState(false)
  const [newOn, setNewOn] = useState<string | null>(null)
  const [pending, setPending] = useState<{ kind: 'lead' | 'deal'; record: Row; to: string; done: () => void } | null>(null)
  const [localStore, setLocalStore] = useState<Record<string, Row[]>>(() => Object.fromEntries([...CFGS, DEALS].map(c => [c.id, c.seed])))
  const store = useMemo<Record<string, Row[]>>(() => {
    const merged = { ...localStore, ...Object.fromEntries(RECORD_IDS.map(id => [id, RECORD_STORES[id].merge(documents[id])])) }
    return { ...merged, partners: partnersWithEmpanelled(merged.partners, EMPANELMENTS_STORE.merge(documents.cp_empanelments)) }
  }, [localStore, documents])
  const [tasks, setTasks] = useState<Row[]>(D.tasks)
  const { mode: colorMode, setMode: setColorMode } = useColorMode()
  useEffect(() => { applyAppearance(documents.appearance) }, [documents.appearance])
  const updateAccess = useMemo(() => (change: (data: typeof accessData) => typeof accessData) => updateDocument('access', change), [updateDocument])
  const directory = useMemo(() => buildDirectory(accessData), [accessData])
  const user = directory.users.find(u => u.email === sessionEmail && u.status !== 'Deactivated') ?? null
  const role = user ? roleForUser(directory, user) : null
  const lastKnown = useRef({ email: '', name: '', role: '' })
  if (user && role) lastKnown.current = { email: user.email, name: user.name, role: role.label }
  useWhatsAppReminders({ enabled: Boolean(user && role && canView(role, 'payments')) && !(syncStatus.shared && syncStatus.lastSynced === null), templates: documents.templates.templates, leads: store.leads, deals: store.deals, visits: store.visits, payments: store.payments, authorEmail: user?.email ?? '', authorName: user?.name ?? '', notify })
  const begin = (next: User) => { writeSession(next.email); setSessionEmail(next.email); setMenu(false); go(roleForUser(directory, next).home) }
  const signIn = (next: User, via: 'demo card' | 'login form') => {
    logEvent('login', { email: next.email, name: next.name, role: roleForUser(directory, next).label, detail: via })
    begin(next)
  }
  const switchRole = (next: User) => {
    const nextLabel = roleForUser(directory, next).label
    logEvent('switch_role', { email: next.email, name: next.name, role: nextLabel, detail: `from ${role?.label} to ${nextLabel}` })
    begin(next)
  }
  const signOut = () => {
    if (user && role) logEvent('logout', { email: user.email, name: user.name, role: role.label, detail: 'Switch role' })
    writeSession(null); setSessionEmail(null); setMenu(false); go('login')
  }
  const resetAll = () => {
    logEvent('reset_data', { email: user?.email ?? 'anonymous', name: user?.name, role: role?.label, detail: 'Reset demo data' })
    void resetDocuments()
  }
  useEffect(() => {
    if (!sessionEmail || user) return
    if (syncStatus.shared && syncStatus.lastSynced === null) return
    const known = lastKnown.current.email === sessionEmail ? lastKnown.current : { name: '', role: '' }
    const stored = accessData.users.find(item => item.email === sessionEmail) ?? accessData.overrides[sessionEmail]
    const reason = stored && stored.roleId && !directory.roles.some(item => item.id === stored.roleId) ? 'role removed by admin' : directory.users.some(item => item.email === sessionEmail) ? 'account deactivated by admin' : 'account deleted by admin'
    logEvent('forced_logout', { email: sessionEmail, name: known.name, role: known.role, detail: reason })
    writeSession(null); setSessionEmail(null); go('login')
  }, [sessionEmail, user, accessData, directory, syncStatus.shared, syncStatus.lastSynced])
  const awaitingFirstSync = Boolean(sessionEmail) && syncStatus.shared && syncStatus.lastSynced === null
  useEffect(() => { if (!role && hash !== 'login' && !awaitingFirstSync) go('login') }, [role, hash, awaitingFirstSync])
  if (!user || !role || hash === 'login') return <><Login directory={directory} onSignIn={signIn} onReset={resetAll} /><SyncNotice status={syncStatus} toast={toast} /></>
  const page = hash || role.home
  const cfg = [...CFGS, DEALS].find(c => c.id === page.split('/')[0])
  const known = isPageId(page.split('/')[0])
  const allowed = known && canView(role, page.split('/')[0] as PageId)
  const homeLabel = PAGE_LABELS[role.home]
  const navItems = (ids: PageId[]) => NAV.filter(n => ids.includes(n.id) && n.id !== role.home && canView(role, n.id))
  const workspace = navItems(['dashboard', 'leads', 'deals', 'inventory', 'visits', 'payments', 'tasks', 'team', 'templates'])
  const channel = navItems(['partners', 'cp-empanelment', 'lead-registrations'])
  const admin = navItems(['lead-statuses', 'settings'])
  const homeNav = NAV.find(n => n.id === role.home)!
  const link = (n: typeof NAV[number]) => <a key={n.id} href={'#/' + n.id} className={'nav' + (pageBase === n.id ? ' on' : '')}><n.icon size={16} />{n.label}</a>
  const demoEmails = ROLES.map(r => r.email)
  const switchable = directory.users.filter(u => u.status !== 'Deactivated' && (!u.builtIn || demoEmails.includes(u.email)))
  const actionsFor = (id: string): RowActions => {
    if (isRecordId(id)) {
      const recordStore = RECORD_STORES[id]
      return { add: row => { updateDocument(id, doc => recordStore.add(doc, row)); void announceRecordAdded(id, row, { templates: documents.templates.templates, leads: store.leads, visits: store.visits, author: { email: user.email, name: user.name }, notify }) }, patch: (rowId, changes) => updateDocument(id, doc => recordStore.patch(doc, rowId, changes)), remove: rowId => updateDocument(id, doc => recordStore.remove(doc, rowId)) }
    }
    const update = (f: (rows: Row[]) => Row[]) => setLocalStore(s => ({ ...s, [id]: f(s[id]) }))
    return { add: row => update(rows => [row, ...rows]), patch: (rowId, changes) => update(rows => rows.map(r => r.id === rowId ? { ...r, ...changes } : r)), remove: rowId => update(rows => rows.filter(r => r.id !== rowId)) }
  }
  const tasksScoped = scopeRows(role, 'tasks', tasks)
  const [pageBase, pageParam] = page.split('/')
  const leadsDocument = documents.lead_settings
  const orderedStatuses = orderStatuses(leadsDocument.statuses, groupNames(leadsDocument))
  const patchLead = (id: string, changes: Row) => updateDocument('leads', doc => RECORD_STORES.leads.patch(doc, id, changes))
  const author = { email: user.email, name: user.name }
  const askChange = (kind: 'lead' | 'deal', record: Row, to: string) => new Promise<void>(done => setPending({ kind, record, to, done }))
  const changeLeadStatus = (lead: Row, nextId: string) => resolveStatus(lead.status, orderedStatuses).id === nextId || !orderedStatuses.some(status => status.id === nextId) ? Promise.resolve() : askChange('lead', lead, nextId)
  const patchDeal = (id: string, changes: Row) => updateDocument('deals', doc => RECORD_STORES.deals.patch(doc, id, changes))
  const changeDealStage = (deal: Row, nextStage: string) => deal.stage === nextStage || !(D.DEAL_STAGES as readonly string[]).includes(nextStage) ? Promise.resolve() : askChange('deal', deal, nextStage)
  const closePending = () => { pending?.done(); setPending(null) }
  const savePending = async (note: string) => {
    if (!pending) return
    if (pending.kind === 'lead') await applyStatusChange({ lead: pending.record, nextId: pending.to, note, statuses: orderedStatuses, templates: documents.templates.templates, visits: store.visits, author, patchLead, notify })
    else await applyStageChange({ deal: pending.record, nextStage: pending.to, note, rules: leadsDocument.dealStageRules, templates: documents.templates.templates, author, patchDeal, notify })
    closePending()
  }
  const roleOf = (email: string, name: string) => {
    const person = (email ? findUser(directory, email) : undefined) ?? directory.users.find(item => item.name === name)
    return person ? roleForUser(directory, person).label : ''
  }
  const crm: CrmValue = {
    statuses: orderedStatuses,
    groups: buildGroups(leadsDocument),
    dealStageRules: leadsDocument.dealStageRules,
    templates: documents.templates.templates,
    whatsappConfig: documents.templates.whatsapp,
    visits: store.visits,
    user: author,
    role,
    canWriteLeads: canCreate(role, 'leads'),
    canWriteDeals: canCreate(role, 'deals'),
    isAdmin: role.id === 'admin',
    roleOf,
    missing: syncStatus.missing,
    notify,
    patchLead,
    changeLeadStatus,
    patchDeal,
    changeDealStage,
  }
  const channelPartners = buildChannelPartnersValue({ documents, updateDocument, store, role, user: author, addPartner: actionsFor('partners').add, notify })
  const reassignLeads = (fromId: string, toId: string) => updateDocument('leads', doc => RECORD_STORES.leads.merge(doc).filter(lead => resolveStatus((lead as Row).status, orderedStatuses).id === fromId).reduce((next, lead) => RECORD_STORES.leads.patch(next, (lead as Row).id, { status: toId }), doc))
  const recordConfig = isRecordModule(pageBase) ? RECORD_CONFIGS[pageBase] : undefined
  const openRecord = recordConfig && pageParam ? scopeRows(role, recordConfig.module, store[recordConfig.module]).find(row => row.id === decodeURIComponent(pageParam)) : undefined
  return (<CrmContext.Provider value={crm}>
    <div className="app">
      <aside className="side">
        <div className="ws"><Logo /><span>{documents.appearance.workspaceName}</span><ChevronDown size={14} /></div>
        <nav>
          <div className="nav-h">Home</div>
          {link(homeNav)}
          <div className="nav-h">Workspace</div>
          {workspace.map(link)}
          {channel.length > 0 && <div className="nav-h">Channel partners</div>}
          {channel.map(link)}
          {admin.length > 0 && <div className="nav-h">Admin</div>}
          {admin.map(link)}
        </nav>
        <div className="me-wrap">
          {menu && <div className="menu">
            <div className="nav-h">Theme</div>
            <div className="menu-mode"><ModeSwitch mode={colorMode} onModeChange={setColorMode} /></div>
            <div className="nav-h">Switch role</div>
            {switchable.map(u => <button key={u.email} className={'menu-i' + (u.email === user.email ? ' on' : '')} onClick={() => switchRole(u)}><span>{roleForUser(directory, u).label}</span><small>{u.name}</small></button>)}
          </div>}
          <div className="me">
            <span className="av">{initials(role.person)}</span>
            <div><b>{role.person}</b><Chip v={role.label} /></div>
            <button className="ico" title="Switch role" onClick={() => setMenu(m => !m)}>{menu ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</button>
          </div>
          <button className="btn wide" onClick={signOut}><LogOut size={14} />Switch role</button>
        </div>
      </aside>
      <main className="main"><ChannelPartnersContext.Provider value={channelPartners}>
        {!known && <div className="pad">Not found</div>}
        {known && !allowed && <AccessDenied homeLabel={homeLabel} onHome={() => go(role.home)} />}
        {allowed && page === 'admin-console' && <AdminConsole store={store} directory={directory} currentEmail={user.email} onChange={updateAccess} sync={syncStatus} />}
        {allowed && page === 'my-day' && <MyDay store={{ ...store, tasks }} role={role} />}
        {allowed && page === 'collections-overview' && <CollectionsOverview store={store} onOpenCollections={() => go('payments')} />}
        {allowed && page === 'partner-portal' && <PartnerPortal store={store} role={role} onSubmitLead={() => { setNewOn('leads'); go('leads') }} />}
        {allowed && page === 'dashboard' && <Dashboard store={store} />}
        {allowed && recordConfig && pageParam && !openRecord && (store[recordConfig.module].some(row => row.id === decodeURIComponent(pageParam)) ? <AccessDenied homeLabel={homeLabel} onHome={() => go(role.home)} /> : <div className="pad">Not found</div>)}
        {allowed && recordConfig && openRecord && <RecordPage key={openRecord.id} record={openRecord} config={recordConfig} canAssign={seesAllRecords(role, recordConfig.module) && canCreate(role, recordConfig.module)} execOptions={EN.includes(openRecord.exec) ? EN : [openRecord.exec, ...EN]} onBack={() => go(recordConfig.module)} />}
        {allowed && cfg && !pageParam && <ObjectView key={cfg.id} cfg={cfg} role={role} rows={scopeRows(role, cfg.id as PageId, store[cfg.id])} actions={actionsFor(cfg.id)} startOpen={newOn === cfg.id} onModalClosed={() => setNewOn(null)} />}
        {allowed && page === 'tasks' && <Tasks tasks={tasksScoped} allTasks={tasks} setTasks={setTasks} role={role} />}
        {allowed && page === 'team' && <Team />}
        {allowed && page === 'templates' && <Templates onChange={mutation => updateDocument('templates', mutation)} onSettingsChange={mutation => updateDocument('lead_settings', mutation)} />}
        {allowed && page === 'cp-empanelment' && <CpEmpanelment />}
        {allowed && page === 'lead-registrations' && <LeadRegistrations />}
        {allowed && page === 'lead-statuses' && <LeadStatuses leads={store.leads} onChange={mutation => updateDocument('lead_settings', mutation)} onReassign={reassignLeads} />}
        {allowed && page === 'settings' && <Settings appearance={documents.appearance} onAppearanceChange={changes => updateDocument('appearance', doc => ({ ...doc, ...changes }))} mode={colorMode} onModeChange={setColorMode} />}
      </ChannelPartnersContext.Provider></main>
    </div>
    {pending && <StatusChangeModal title={pending.kind === 'lead' ? 'Update status' : 'Update stage'} required={pending.kind === 'lead'} from={pending.kind === 'lead' ? <StatusChip value={pending.record.status} /> : <Chip v={String(pending.record.stage)} />} to={pending.kind === 'lead' ? <StatusChip value={pending.to} /> : <Chip v={pending.to} />} onSave={savePending} onCancel={closePending} />}
    <SyncNotice status={syncStatus} toast={toast} />
  </CrmContext.Provider>)
}

function ObjectView({ cfg, role, rows, actions, startOpen, onModalClosed }: { cfg: Cfg; role: Role; rows: Row[]; actions: RowActions; startOpen: boolean; onModalClosed: () => void }) {
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [sort, setSort] = useState<{ k: string; d: 1 | -1 } | null>(null)
  const [open, setOpen] = useState<Row | null>(null)
  const { statuses, changeDealStage } = useCrm()
  const [modal, setModal] = useState(startOpen)
  const editable = canCreate(role, cfg.id as PageId)
  const closeModal = () => { setModal(false); onModalClosed() }
  const [mode, setMode] = useState<'table' | 'board'>(cfg.id === 'deals' ? 'board' : 'table')
  const list = useMemo(() => {
    const s = q.toLowerCase()
    let out = rows.filter(r => (!status || (cfg.id === 'leads' ? resolveStatus(r.status, statuses).id : r[cfg.statusKey!]) === status) && (!s || Object.values(r).some(v => String(v).toLowerCase().includes(s))))
    if (sort) out = [...out].sort((a, b) => (a[sort.k] > b[sort.k] ? 1 : a[sort.k] < b[sort.k] ? -1 : 0) * sort.d)
    return out
  }, [rows, q, status, sort, cfg, statuses])
  const Icon = NAV.find(n => n.id === cfg.id)!.icon
  const forcedValues: Row = role.id === 'partner' && cfg.id === 'leads' ? { source: 'Channel Partner', partner: D.DEMO_PARTNER.firm } : role.ownOnly && ['leads', 'visits', 'deals'].includes(cfg.id) ? { exec: role.person } : {}
  const forced = Object.keys(forcedValues).filter(k => k !== 'partner')
  const move = (id: string, stage: string) => { const deal = rows.find(r => r.id === id); if (deal) void changeDealStage(deal, stage) }
  return (
    <>
      <TopBar title={cfg.label} icon={<Icon size={16} />}>
        <span className="count">{list.length}</span>
        {cfg.id === 'deals' && <div className="seg"><button className={mode === 'board' ? 'on' : ''} onClick={() => setMode('board')}><LayoutGrid size={14} />Kanban</button><button className={mode === 'table' ? 'on' : ''} onClick={() => setMode('table')}><Table2 size={14} />Table</button></div>}
        <div className="search"><Search size={14} /><input placeholder="Search…" value={q} onChange={e => setQ(e.target.value)} /></div>
        {cfg.id === 'leads' && <label className="sel"><Filter size={14} /><StatusSelect value={status} allLabel="All statuses" onChange={setStatus} /></label>}
        {cfg.statusKey && cfg.id !== 'leads' && <label className="sel"><Filter size={14} /><select value={status} onChange={e => setStatus(e.target.value)}><option value="">All {cfg.statusKey === "stage" ? "stages" : "statuses"}</option>{cfg.statusOpts!.map(o => <option key={o}>{o}</option>)}</select></label>}
        <label className="sel"><ArrowUpDown size={14} /><select value={sort ? sort.k + '|' + sort.d : ''} onChange={e => { const [k, d] = e.target.value.split('|'); setSort(k ? { k, d: Number(d) as 1 | -1 } : null) }}><option value="">Sort</option>{cfg.cols.flatMap(c => [<option key={c.key + 1} value={c.key + '|1'}>{c.label} ↑</option>, <option key={c.key + 2} value={c.key + '|-1'}>{c.label} ↓</option>])}</select></label>
        {editable && <button className="btn pri" onClick={() => setModal(true)}><Plus size={14} />New</button>}
      </TopBar>
      {cfg.id === 'deals' && mode === 'board' ? (
        <div className="board">
          {D.DEAL_STAGES.map(st => {
            const cards = list.filter(r => r.stage === st)
            return (
              <div key={st} className="col" onDragOver={e => e.preventDefault()} onDrop={e => { if (editable) move(e.dataTransfer.getData('id'), st) }}>
                <div className="col-h"><Chip v={st} /><span className="count">{cards.length}</span><span className="sum">{inrShort(cards.reduce((s, c) => s + c.value, 0))}</span></div>
                {cards.map(c => (
                  <div key={c.id} className="card" draggable={editable} onDragStart={e => e.dataTransfer.setData('id', c.id)} onClick={() => setOpen(c)}>
                    <div className="card-t">{c.unit}</div>
                    <div className="card-s">{c.customer}</div>
                    <div className="card-f"><b>{inrShort(c.value)}</b><span className="av sm" title={c.exec}>{initials(c.exec)}</span></div>
                  </div>
                ))}
              </div>
            )
          })}
        </div>
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th className="chk"><input type="checkbox" /></th>{cfg.cols.map(c => <th key={c.key} style={{ minWidth: c.w }} onClick={() => setSort(s => s?.k === c.key ? (s.d === 1 ? { k: c.key, d: -1 } : null) : { k: c.key, d: 1 })}>{c.label}{sort?.k === c.key && (sort.d === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}</th>)}</tr></thead>
            <tbody>{list.map(r => <tr key={r.id} onClick={() => setOpen(r)} className={open?.id === r.id ? 'sel-row' : ''}><td className="chk" onClick={e => e.stopPropagation()}><input type="checkbox" /></td>{cfg.cols.map(c => <td key={c.key}>{cell(c, r)}</td>)}</tr>)}</tbody>
          </table>
          {!list.length && <div className="empty">No records match.</div>}
        </div>
      )}
      {open && isRecordModule(cfg.id) && <RecordDrawer key={open.id} record={rows.find(r => r.id === open.id) ?? open} config={RECORD_CONFIGS[cfg.id]} manage={editable} canAssign={seesAllRecords(role, cfg.id) && editable} execOptions={EN.includes(open.exec) ? EN : [open.exec, ...EN]} fields={cfg.cols.map(c => <div className="fr" key={c.key}><label>{c.label}</label><div>{cell(c, rows.find(r => r.id === open.id) ?? open)}</div></div>)} onDelete={() => { if (confirm(`Delete ${cfg.singular.toLowerCase()} "${open[cfg.titleKey]}"? This cannot be undone.`)) { actions.remove(open.id); setOpen(null) } }} onClose={() => setOpen(null)} />}
      {open && !isRecordModule(cfg.id) && <Drawer key={open.id} cfg={cfg} row={rows.find(r => r.id === open.id) ?? open} manage={isRecordId(cfg.id) && editable} canAssign={seesAllRecords(role, cfg.id as PageId) && cfg.fields.some(f => f.key === 'exec')} actions={actions} onClose={() => setOpen(null)} />}
      {modal && editable && <NewModal cfg={cfg} hidden={forced} onClose={closeModal} onSave={row => { actions.add({ ...row, ...forcedValues, id: newId(cfg.prefix) }); closeModal() }} />}
    </>
  )
}

function Drawer({ cfg, row, manage, canAssign, actions, onClose }: { cfg: Cfg; row: Row; manage: boolean; canAssign: boolean; actions: RowActions; onClose: () => void }) {
  const acts = D.activities(cfg.kind, row)
  const execOptions = EN.includes(row.exec) ? EN : [row.exec, ...EN]
  const [mode, setMode] = useState<string>(String(row.mode ?? D.PAYMENT_MODES[0]))
  const patch = (changes: Row) => actions.patch(row.id, changes)
  const recordPayment = () => patch({ status: 'Paid', paid: row.amount, mode, paidOn: new Date().toISOString() })
  const changeStatus = (status: string) => {
    if (cfg.id !== 'payments') return patch({ [cfg.statusKey!]: status })
    if (status === 'Paid') recordPayment()
    else patch({ status, paid: 0, paidOn: '' })
  }
  const remove = () => {
    if (!confirm(`Delete ${cfg.singular.toLowerCase()} "${row[cfg.titleKey]}"? This cannot be undone.`)) return
    actions.remove(row.id)
    onClose()
  }
  const extras: ReactNode = cfg.id === 'visits' ? <>
    <CommitInput key={'w' + row.when} label="Date & time" type="datetime-local" value={toInputDateTime(row.when)} onCommit={value => { const iso = fromInput(value); if (iso) patch({ when: iso, ...(row.status === 'Scheduled' ? { status: 'Rescheduled' } : {}) }) }} />
    <CommitInput key={'f' + row.feedback} label="Feedback" maxLength={120} value={row.feedback === '—' ? '' : String(row.feedback ?? '')} onCommit={value => patch({ feedback: value.trim() })} />
  </> : cfg.id === 'payments' ? <>
    {row.status !== 'Paid' && <>
      <label className="in"><span>Payment mode</span><select value={mode} onChange={e => setMode(e.target.value)}>{D.PAYMENT_MODES.map(o => <option key={o}>{o}</option>)}</select></label>
      <button className="btn pri" onClick={recordPayment}><Wallet size={14} />Record payment</button>
    </>}
    <CommitInput key={'d' + row.due} label="Due date" type="date" value={toInputDate(row.due)} onCommit={value => { const iso = fromInput(value); if (iso) patch({ due: iso, ...(row.status !== 'Paid' ? { status: new Date(iso) < new Date() ? 'Overdue' : 'Due' } : {}) }) }} />
    <CommitInput key={'a' + row.amount} label="Amount (₹)" type="number" value={String(row.amount)} onCommit={value => { const amount = Number(value); if (amount > 0) patch({ amount, ...(row.status === 'Paid' ? { paid: amount } : {}) }) }} />
  </> : null
  return (
    <div className="drawer">
      <div className="dr-h"><span className="av lg">{initials(String(row[cfg.titleKey]).replace(/[^A-Za-z0-9 ]/g, '') || 'S')}</span><div><div className="dr-t">{String(row[cfg.titleKey])}</div><small>{cfg.singular} · {row.id}</small></div><button className="ico" onClick={onClose}><X size={16} /></button></div>
      <div className="dr-b">
        {manage && <>
          <div className="sec">Manage</div>
          <label className="in"><span>{cfg.statusKey === 'stage' ? 'Stage' : 'Status'}</span><select value={row[cfg.statusKey!]} onChange={e => changeStatus(e.target.value)}>{cfg.statusOpts!.map(o => <option key={o}>{o}</option>)}</select></label>
          {extras}
          {canAssign && <label className="in"><span>Assigned to</span><select value={row.exec} onChange={e => patch({ exec: e.target.value })}>{execOptions.map(o => <option key={o}>{o}</option>)}</select></label>}
          <button className="btn" onClick={remove}><Trash2 size={14} />Delete {cfg.singular.toLowerCase()}</button>
        </>}
        <div className="sec">Fields</div>
        {cfg.cols.map(c => <div className="fr" key={c.key}><label>{c.label}</label><div>{cell(c, row)}</div></div>)}
        {cfg.id === 'partners' && <PartnerLinks partner={row} />}
        <div className="sec">Timeline</div>
        <ul className="tl">{acts.map((a, i) => <li key={i}><i /><div>{a.text}<small>{fmtDT(a.when)}</small></div></li>)}</ul>
      </div>
    </div>
  )
}

function validate(cfg: Cfg, v: Row) {
  const filled = (key: string) => String(v[key] ?? '').trim() !== ''
  if (cfg.id === 'leads') return !filled('name') ? 'Name is required' : !filled('phone') && !filled('email') ? 'Enter a phone number or an email' : ''
  if (cfg.id === 'deals') return !filled('unit') ? 'Unit is required' : !filled('customer') ? 'Customer is required' : !(Number(v.value) > 0) ? 'Value must be greater than 0' : filled('phone') && !validPhone(String(v.phone).trim()) ? 'Enter a valid phone number (8 to 16 digits)' : filled('email') && !validEmail(String(v.email).trim()) ? 'Enter a valid email address' : ''
  if (cfg.id === 'visits') return !filled('lead') ? 'Lead name is required' : !filled('project') ? 'Project is required' : !fromInput(String(v.when ?? '')) ? 'Date and time are required' : ''
  if (cfg.id === 'payments') return !filled('booking') ? 'Booking is required' : !filled('customer') ? 'Customer is required' : !filled('milestone') ? 'Milestone is required' : !fromInput(String(v.due ?? '')) ? 'Due date is required' : !(Number(v.amount) > 0) ? 'Amount must be greater than 0' : ''
  return ''
}

const INPUT_TYPES = { number: 'number', date: 'date', datetime: 'datetime-local', text: 'text' }

function NewModal({ cfg, hidden, onClose, onSave }: { cfg: Cfg; hidden: string[]; onClose: () => void; onSave: (r: Row) => void }) {
  const fields = cfg.fields.filter(f => !hidden.includes(f.key))
  const { statuses } = useCrm()
  const [v, setV] = useState<Row>(() => Object.fromEntries(cfg.fields.map(f => [f.key, f.type === 'leadStatus' ? statuses[0]?.id ?? DEFAULT_STATUS_ID : f.type === 'select' ? f.options![0] : f.type === 'number' ? 0 : ''])))
  const [error, setError] = useState('')
  const save = () => {
    const problem = validate(cfg, v)
    if (problem) return setError(problem)
    if (isRecordId(cfg.id)) {
      const clean = Object.fromEntries(cfg.fields.map(f => [f.key, f.type === 'date' || f.type === 'datetime' ? fromInput(String(v[f.key])) : typeof v[f.key] === 'string' ? v[f.key].trim() : v[f.key]]))
      const extra: Row = cfg.id === 'deals' ? { unitId: '' } : cfg.id === 'payments' ? { paid: 0, mode: D.PAYMENT_MODES[0], status: new Date(clean.due) < new Date() ? 'Overdue' : 'Due' } : {}
      return onSave({ ...clean, ...extra, created: new Date().toISOString() })
    }
    const row: Row = { ...v, created: new Date().toISOString(), when: new Date().toISOString(), due: new Date().toISOString(), paid: 0, leads: 0, bookings: 0, sba: v.sba ?? 0 }
    if (cfg.id === 'inventory') { row.rate = row.sba ? Math.round(row.price / row.sba) : 0 }
    onSave(row)
  }
  return (
    <div className="ov" onMouseDown={onClose}>
      <div className="modal" onMouseDown={e => e.stopPropagation()}>
        <div className="mo-h">New {cfg.singular}<button className="ico" onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b">{fields.map(f => (
          <label key={f.key} className="in"><span>{f.label}</span>
            {f.type === 'leadStatus' ? <StatusSelect value={v[f.key]} onChange={value => setV({ ...v, [f.key]: value })} /> : f.type === 'select' ? <select value={v[f.key]} onChange={e => setV({ ...v, [f.key]: e.target.value })}>{f.options!.map(o => <option key={o}>{o}</option>)}</select>
              : <input type={INPUT_TYPES[f.type ?? 'text']} maxLength={f.type === 'text' || !f.type ? 120 : undefined} min={f.type === 'number' ? 0 : undefined} value={v[f.key]} onChange={e => setV({ ...v, [f.key]: f.type === 'number' ? Number(e.target.value) : e.target.value })} />}
          </label>))}{error && <p className="login-err">{error}</p>}</div>
        <div className="mo-f"><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={save}>Create</button></div>
      </div>
    </div>
  )
}

function Dashboard({ store }: { store: Record<string, Row[]> }) {
  const leads = store.leads, deals = store.deals, units = store.inventory
  const booked = deals.filter(d => ['Token Paid', 'Agreement', 'Registration', 'Possession'].includes(d.stage))
  const rev = booked.reduce((s, d) => s + d.value, 0)
  const visitsMonth = store.visits.filter(v => v.when.startsWith('2026-11')).length
  const months = ['Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov'], mv = [6, 8, 7, 11, 9, 13]
  const mx = Math.max(...mv)
  const stageCounts = D.DEAL_STAGES.map(s => ({ s, n: deals.filter(d => d.stage === s).length }))
  const smax = Math.max(...stageCounts.map(x => x.n))
  const top = [...store.partners].sort((a, b) => b.bookings - a.bookings).slice(0, 6)
  const kpis = [['Total Leads', leads.length, '+12% vs last month'], ['Site Visits (Nov)', visitsMonth, 'this month'], ['Bookings', booked.length, 'token paid and beyond'], ['Revenue Booked', '₹' + (rev / 1e7).toFixed(1) + ' Cr', 'across all projects'], ['Inventory Available', units.filter(u => u.status === 'Available').length, `of ${units.length} units`]]
  return (
    <>
      <TopBar title="Dashboard" icon={<LayoutDashboard size={16} />} />
      <div className="pad">
        <div className="kpis">{kpis.map(k => <div className="kpi" key={k[0]}><small>{k[0]}</small><b>{k[1]}</b><span>{k[2]}</span></div>)}</div>
        <div className="grid2">
          <div className="panel"><h3>Bookings by month</h3>
            <svg viewBox="0 0 360 170" className="chart">{mv.map((v, i) => { const h = v / mx * 120; return <g key={i}><rect x={20 + i * 56} y={140 - h} width={34} height={h} rx={4} style={{ fill: i === mv.length - 1 ? 'var(--accent)' : 'var(--chart)' }} /><text x={37 + i * 56} y={134 - h} textAnchor="middle" fontSize="11" style={{ fill: 'var(--tx-2)' }}>{v}</text><text x={37 + i * 56} y={158} textAnchor="middle" fontSize="11" style={{ fill: 'var(--mut)' }}>{months[i]}</text></g> })}</svg></div>
          <div className="panel"><h3>Pipeline funnel</h3>{stageCounts.map(x => <div className="fun" key={x.s}><span>{x.s}</span><div><i style={{ width: x.n / smax * 100 + '%' }} /></div><b>{x.n}</b></div>)}</div>
        </div>
        <div className="panel"><h3>Top channel partners</h3>
          <table className="tbl small"><thead><tr><th>Firm</th><th>City</th><th>Leads</th><th>Bookings</th><th>Commission</th></tr></thead><tbody>{top.map(p => <tr key={p.id}><td>{p.firm}</td><td>{p.city}</td><td className="num">{p.leads}</td><td className="num">{p.bookings}</td><td className="num">{p.commission}%</td></tr>)}</tbody></table></div>
      </div>
    </>
  )
}

function Tasks({ tasks, allTasks, setTasks, role }: { tasks: Row[]; allTasks: Row[]; setTasks: (t: Row[]) => void; role: Role }) {
  const [q, setQ] = useState('')
  const list = tasks.filter(t => (t.title + t.lead + t.exec).toLowerCase().includes(q.toLowerCase()))
  return (<>
    <TopBar title="Tasks" icon={<CheckSquare size={16} />}><div className="search"><Search size={14} /><input placeholder="Search…" value={q} onChange={e => setQ(e.target.value)} /></div>
      {canCreate(role, 'tasks') && <button className="btn pri" onClick={() => { const t = prompt('Task title'); if (t) setTasks([{ id: 'T-' + Date.now(), title: t, lead: '—', due: new Date().toISOString(), exec: role.person, done: false, priority: 'Medium' }, ...allTasks]) }}><Plus size={14} />New</button>}</TopBar>
    <div className="pad"><div className="panel tasks">{list.map(t => <label key={t.id} className={'task' + (t.done ? ' done' : '')}><input type="checkbox" checked={t.done} onChange={() => setTasks(allTasks.map(x => x.id === t.id ? { ...x, done: !x.done } : x))} /><span className="tt">{t.title}</span><span className="muted">{t.lead}</span><Chip v={t.priority} /><span className="muted">{t.exec}</span><span className="muted">{fmtDate(t.due)}</span></label>)}</div></div>
  </>)
}

function Team() {
  return (<>
    <TopBar title="Sales Team" icon={<UserCog size={16} />} />
    <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Executive</th><th>Leads</th><th>Site visits</th><th>Target (bookings)</th><th>Achieved</th><th style={{ minWidth: 200 }}>Progress</th></tr></thead>
      <tbody>{D.EXECS.map(e => { const p = Math.round(e.achieved / e.target * 100); return <tr key={e.name}><td><span className="av sm">{initials(e.name)}</span> {e.name}</td><td className="num">{e.leads}</td><td className="num">{e.visits}</td><td className="num">{e.target}</td><td className="num">{e.achieved}</td><td><div className="bar"><i style={{ width: Math.min(p, 100) + '%', background: p >= 100 ? '#2f9e5b' : 'var(--chart)' }} /></div><small>{p}%</small></td></tr> })}</tbody></table></div>
  </>)
}

type SettingsProps = { appearance: AppearanceDoc; onAppearanceChange: (changes: Partial<AppearanceDoc>) => void; mode: ColorMode; onModeChange: (mode: ColorMode) => void }

function Settings({ appearance, onAppearanceChange, mode, onModeChange }: SettingsProps) {
  return (<>
    <TopBar title="Settings" icon={<SettingsIcon size={16} />} />
    <div className="pad narrow">
      <AppearanceSettings appearance={appearance} onChange={onAppearanceChange} mode={mode} onModeChange={onModeChange} />
      <WorkspaceSettings appearance={appearance} onChange={onAppearanceChange} />
      <div className="panel"><h3>Members</h3>{D.members.map(m => <div className="mem" key={m.email}><span className="av">{initials(m.name)}</span><div><b>{m.name}</b><small>{m.email}</small></div><Chip v={m.role} /></div>)}</div>
    </div>
  </>)
}
