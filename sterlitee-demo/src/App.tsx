// Page styles stay in the entry bundle, in this order, whichever page chunk loads first.
import { ownerFilter, useCollection } from './crm/receivablesClient'
import { isClosed, scheduleAmounts, taxContext } from '../functions/src/crm/taxSnapshot'
import { isLapsed, withoutLapsed } from '../functions/src/crm/demandLib'
import { paymentName } from '../functions/src/crm/listsLib'
import './ui/display.css'
import './ui/feedback.css'
import './ui/controls.css'
import './inventory.css'
import './styles/crm-settings.css'
import './styles/bookings.css'
import './gre/greCheckin.css'
import './styles/pages.css'
import './styles/hr.css'
import './styles/hr-exits.css'
import './styles/hr-payroll.css'
import './styles/hr-performance.css'
import './styles/call-logs.css'
import './styles/taxRegisters.css'
import { lazy, Suspense, useMemo, useRef, useState, useEffect, type ReactNode } from 'react'
import { HardHat, ShoppingCart, ConciergeBell, FileSpreadsheet, HandCoins, Megaphone, Network, Landmark, ReceiptText, TrendingUp, MessageCircle, PhoneCall, Menu, LayoutDashboard, Users, Handshake, Building2, CalendarCheck, Briefcase, Wallet, CheckSquare, UserCog, Settings as SettingsIcon, Search, Plus, X, ArrowUp, ArrowDown, Filter, ArrowUpDown, LayoutGrid, Table2, ChevronDown, ChevronUp, LogOut, Scale, ShieldCheck, Sun, Trash2, FileText, Tags, BadgeCheck, ClipboardCheck, UserRound, Contact, UserPlus, CalendarClock, Banknote, Target, DoorOpen, SlidersHorizontal, Receipt, LifeBuoy, BookMarked } from 'lucide-react'
import * as D from './data'
import { inr, inrExact, inrShort, fmtDate, fmtDT, fromInput, toInputDate, toInputDateTime, validEmail, validPhone } from './data/util'
import { Chip, EmptyState, SkeletonCards, SkeletonRows, TopBar, Logo, chipColor, initials } from './ui'
import { reasonError } from '../functions/src/crm/assignLib'
import { MAX_TAGS, assignChanges, auditDetail, bulkStatusOptions, canBulkAssign, confirmText, pinChanges, selectedRows, tagChanges, tagRowsSkipped, toggleAll, toggleId, type BulkKind } from './crm/bulkActions'
import { TagChips, TagFilter } from './crm/TagChips'
import { customFilterDefs, customListColumns, itemsOfList, loadChoices, matchesCustomFilters, saveChoices, SOURCE_COLUMNS, SOURCE_COLUMNS_HIDDEN, visibleColumns, withCustomColumns, type ColumnChoices } from './crm/columns'
import { useSubmit } from './crm/useSubmit'
import type { LeadViewId } from './crm/crmSettings'
import { sortRows } from './crm/sortRows'
import { BAND_LABEL, SCORE_BANDS, scoreRank, type ScoreBand } from '../functions/src/crm/scoringLib'
import { buildLeadViewContext, isArchived, matchesLeadView, visibleLeadViews } from './crm/leadViews'
import { downloadPermitted, leadColumns, toCsv, csvFilename } from './crm/csvExport'
import { NameText, PhoneText, maskName, maskPhone, usePhoneMasked } from './crm/mask'
import { useSession } from './auth/session'
import { SessionsPanel } from './auth/SessionsPanel'
import { istDate, istToday } from './pages/myDay'
import { NoAccess } from './auth/Login'
import { mayFinance } from '../functions/src/crm/financeSettingsLib'
import { FINANCE_PAGES, PAGE_LABELS, canCreate, canOpenMarketing, canView, isPageId, scopeRows, seesAllRecords, withPermissions, type PageId, type Role } from './auth/roles'
import { buildDirectory, findUser, roleForUser, type Directory } from './auth/directory'
import { logAudit, logEvent } from './auth/activityLog'
import { useSharedDocuments, type ToastAction } from './auth/useSharedDocuments'
import { pageNeeds } from './data/pageNeeds'
import { ConfirmDialog, Dialog } from './ui/Dialog'
import { OwnLoginDialog } from './auth/OwnLoginDialog'
import { StatTile } from './ui/StatTile'
import { Button } from './ui/Button'
import { leaveGuardAllows } from './leaveGuard'
import { whenLabel } from './crm/whenLabel'
import { RecordPaymentDialog } from './crm/RecordPaymentDialog'
import type { PaymentInput } from './crm/paymentRecord'
import { RECORD_IDS, RECORD_STORES, isRecordId } from './data/records'
import { SyncNotice } from './auth/SyncNotice'
import { UpdateBar } from './UpdateBar'
import { CrmContext, useCrm, type CrmValue } from './crm/context'
import { CommitInput } from './crm/fields'
import { StatusChip, StatusSelect } from './crm/StatusSelect'
import { GreBadge } from './crm/GreBadge'
import { RecordDrawer, ROW_SELECTOR } from './crm/RecordDrawer'
import { useDismiss } from './ui/useDismiss'
import { checkInVisit } from './data/crmCollections'
import { StatusChangeModal } from './crm/StatusChangeModal'
import { asksLossReason, competitorOptions, lossReasonOptions, type LossChoice } from './crm/lossReason'
import { DashboardReports } from './crm/DashboardReports'
import { resolveLegacyPage, settingsTabsFor, tabsFor } from './nav'
import { SettingsPage } from './pages/SettingsPage'
import { DataSection, type DataSectionProps } from './pages/crmSettings/DataSection'
import { SignInActivity, useSignInSummary } from './pages/SignInActivity'
import { buildInventoryValue } from './crm/inventoryActions'
import type { Deal, Lead, Payment } from './data'
import { AssigneeOptions, assigneePatch, assigneeValue, pickableStaff, type Staff } from './crm/staff'
import { SignOutCheck } from './construction/SignOutCheck'
import { clearConstructionDrafts } from './construction/drafts'
import { NotificationBell } from './crm/NotificationBell'
import { updatedLabel, useDashboardSummary } from './crm/dashboardSummary'
import { RECORD_CONFIGS, digitsOnly, findDuplicateEmail, findDuplicatePhone, isBlank, isRecordModule, phoneProblem, recordHash } from './crm/recordConfig'
import { applyStageChange, applyStatusChange } from './crm/statusFlow'
import { buildGroups, orderStatuses, groupNames, resolveStatus, DEFAULT_STATUS_ID } from './crm/leadStatuses'
import { CrmSettingsContext, useCrmSettings } from './crm/crmSettings'
import { FORM_MODULES, fieldLabel, isFieldRequired, isFieldVisible, type FormModule, type FormSettings } from './crm/formSettings'
import { DEFAULT_LISTS, activeItems, colorOf, idsWhere, labelOf, type ConfigItem, type Lists } from '../functions/src/crm/listsLib'
import { computeKpis } from './crm/dashboardKpis'
import { usePresence } from './hr/presence'
import { hrParam, isHrPage } from './hr/routes'
import { lazyPage, reloadOnStale, RetryError } from './lazyPage'
import { GlobalSearch } from './search/GlobalSearch'
import { MyTiles } from './views/MyTiles'
import { SavedViews } from './views/SavedViews'
import { LoadMore, useVisibleRows } from './ui/useVisibleRows'
import type { HrEnv } from './hr/env'
import { TeamCard } from './hr/TeamCard'
import { NoticesCard } from './hr/NoticesCard'
import { ScheduleModal } from './crm/ScheduleModal'
import { ARCHIVED_ONLY_MESSAGE, leadOwnerOption, searchLeads } from './crm/leadPick'
import { checkCustom, CustomFieldInputs, type CustomValues } from './crm/customFieldInputs'
import { buildScheduledRow, hasOpenVisit, scheduleNote, type ScheduleInput } from './crm/schedule'
import { createActivity } from './auth/leadActivities'
import { AppearanceSettings, ModeSwitch, WorkspaceSettings } from './pages/Appearance'
import { applyAppearance, useColorMode, type AppearanceDoc, type ColorMode } from './theme'
import { AccessDenied, AdminConsole, CollectionsOverview, MyDay } from './pages/Homes'

const Inventory = lazyPage(() => import('./pages/Inventory').then(m => m.Inventory), PAGE_LABELS.inventory)
const UnitCostSheet = lazyPage(() => import('./pages/UnitCostSheet').then(m => m.UnitCostSheet), PAGE_LABELS.inventory)
const RatesPage = lazyPage(() => import('./pages/Rates').then(m => m.RatesPage))
const CrmSettingsPage = lazyPage(() => import('./pages/CrmSettings').then(m => m.CrmSettingsPage))
const RecordPage = lazyPage(() => import('./pages/RecordPage').then(m => m.RecordPage), '')
const ApprovalsPage = lazyPage(() => import('./pages/Approvals').then(m => m.ApprovalsPage), PAGE_LABELS.approvals)
const Privacy = lazyPage(() => import('./privacy/Privacy').then(m => m.Privacy), PAGE_LABELS.privacy)
const LegalPage = lazyPage(() => import('./legal/LegalPage').then(m => m.LegalPage), PAGE_LABELS.legal)
const PurchasePage = lazyPage(() => import('./procurement/PurchasePage').then(m => m.PurchasePage), PAGE_LABELS.purchase)
const ConstructionScreen = lazyPage(() => import('./construction/ConstructionScreen').then(m => m.ConstructionScreen), PAGE_LABELS.construction)
const Tasks = lazyPage(() => import('./pages/Tasks').then(m => m.Tasks), PAGE_LABELS.tasks)
const CallLogs = lazyPage(() => import('./pages/CallLogs').then(m => m.CallLogs), PAGE_LABELS['call-logs'])
const MetaHub = lazyPage(() => import('./pages/MetaHub').then(m => m.MetaHub), PAGE_LABELS.meta)
const WhatsApp = lazyPage(() => import('./pages/WhatsApp').then(m => m.WhatsApp), PAGE_LABELS.whatsapp)
const CommandCentre = lazyPage(() => import('./command/CommandCentre').then(m => m.CommandCentre), PAGE_LABELS.command)
const LeadStatuses = lazyPage(() => import('./pages/LeadStatuses').then(m => m.LeadStatuses))
const Templates = lazyPage(() => import('./pages/Templates').then(m => m.Templates))
const Bookings = lazyPage(() => import('./pages/Bookings').then(m => m.Bookings), PAGE_LABELS.bookings)
const Receivables = lazyPage(() => import('./pages/Receivables').then(m => m.Receivables), PAGE_LABELS.receivables)
const PayablesPage = lazyPage(() => import('./pages/Payables').then(m => m.PayablesPage), PAGE_LABELS.payables)
const Commissions = lazyPage(() => import('./pages/Commissions').then(m => m.Commissions), PAGE_LABELS.commissions)
const PartnersPage = lazyPage(() => import('./partners/PartnersPage').then(m => m.PartnersPage), PAGE_LABELS.partners)
const MarketingPage = lazyPage(() => import('./marketing/MarketingPage').then(m => m.MarketingPage), PAGE_LABELS.marketing)
const BankCash = lazyPage(() => import('./pages/BankCash').then(m => m.BankCash), PAGE_LABELS['bank-cash'])
const Profitability = lazyPage(() => import('./pages/Profitability').then(m => m.Profitability), PAGE_LABELS.profitability)
const TaxRegisters = lazyPage(() => import('./pages/TaxRegisters').then(m => m.TaxRegisters), PAGE_LABELS['tax-registers'])
const ServiceRequests = lazyPage(() => import('./pages/ServiceRequests').then(m => m.ServiceRequests), PAGE_LABELS.service)
const HrRouter = lazyPage(() => import('./hr/HrRouter').then(m => m.HrRouter))

type Row = Record<string, any>
type RowActions = { add: (row: Row) => void; patch: (id: string, changes: Row) => void; remove: (id: string) => void; patchMany?: (ids: string[], changes: Row) => void | Promise<void>; patchEach?: (changes: { id: string; changes: Row }[]) => void | Promise<void> }
type Col = { key: string; label: string; charges?: Lists['chargeTypes']; hasValue?: (row: Row) => boolean; w?: number; list?: readonly ConfigItem[]; kind?: 'chip' | 'tags' | 'status' | 'money' | 'date' | 'datetime' | 'text' | 'num' | 'phone'; fmt?: (v: any, row: Row) => string }
type Field = { key: string; label: string; type?: 'text' | 'number' | 'select' | 'date' | 'datetime' | 'leadStatus' | 'lead'; options?: readonly string[]; labels?: Record<string, string>; def?: any; optional?: boolean }
interface Cfg { id: string; label: string; singular: string; kind: string; cols: Col[]; statusKey?: string; statusOpts?: readonly string[]; statusLabels?: Record<string, string>; fields: Field[]; titleKey: string; prefix: string; seed: Row[]; card?: Col[] }

const sel = (key: string, label: string, options: readonly string[], optional?: boolean, labels?: Record<string, string>): Field => ({ key, label, type: 'select', options, optional, ...(labels ? { labels } : {}) })
// Worked out from the booking, never stored: an open instalment of a cancelled or archived booking is owed by nobody.
const LAPSED_STATUS = 'Booking cancelled'
const widthStyle = (width: string) => ({ width })
const minWidthStyle = (minWidth: number | string | undefined) => ({ minWidth })
const ids = (items: readonly ConfigItem[]) => activeItems(items).map(item => item.id)
const labelMap = (items: readonly ConfigItem[]) => Object.fromEntries(items.map(item => [item.id, item.label]))
const listSel = (key: string, label: string, items: readonly ConfigItem[], optional?: boolean) => sel(key, label, ids(items), optional, labelMap(items))
const txt = (key: string, label: string): Field => ({ key, label })
const num = (key: string, label: string): Field => ({ key, label, type: 'number' })
const when = (key: string, label: string, type: 'date' | 'datetime'): Field => ({ key, label, type })
const withExecs = (cfg: Cfg, staff: Staff[]): Cfg => ({ ...cfg, fields: cfg.fields.map(f => (f.key === 'exec' ? { ...f, options: staff.map(person => person.email), labels: Object.fromEntries(staff.map(person => [person.email, person.name])) } : f)) })
const newId = (prefix: string) => prefix + (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Date.now().toString(36) + Math.random().toString(36).slice(2, 8))

// Option lists come from CRM settings; with no settings document they are the built-in lists, so nothing changes until an admin edits them.
function buildCfgs(lists: Lists, finance?: Parameters<typeof taxContext>[0]['finance']): { cfgs: Cfg[]; deals: Cfg } {
  const tax = taxContext({ lists, finance })
  const beforeGst = (value: number, row: Row) => inr(scheduleAmounts({ ...row, amount: value }, tax.finance, tax.taxableCharges).before / 100)
  const cfgs: Cfg[] = [
  { id: 'leads', label: 'Leads', singular: 'Lead', kind: 'lead', prefix: 'L-', titleKey: 'name', seed: [], card: [{ key: 'phone', label: 'Phone', kind: 'phone' }, { key: 'temperature', label: 'Temperature', kind: 'chip', list: lists.temperatures }, { key: 'exec', label: 'Assigned to' }, { key: 'followUpDate', label: 'Follow-up', kind: 'date' }], statusKey: 'status', statusOpts: D.LEAD_STATUS,
    cols: [{ key: 'name', label: 'Name', w: 170 }, { key: 'phone', label: 'Phone', w: 140, kind: 'phone' }, { key: 'email', label: 'Email', w: 220 }, { key: 'source', label: 'Source', w: 130, kind: 'chip', list: lists.sources }, { key: 'partner', label: 'Channel partner', w: 190, fmt: v => (!['', 'undefined', 'null'].includes(String(v ?? '').trim()) ? labelOf(lists.channelPartners, String(v).trim()) : '–') }, { key: 'budget', label: 'Budget', w: 120, fmt: (v, row) => (row.budgetRange ? labelOf(lists.budgetRanges, row.budgetRange) : Number(v) > 0 ? inrShort(v) : '–'), hasValue: row => Boolean(row.budgetRange) || Number(row.budget) > 0 }, { key: 'config', label: 'Config', w: 90, kind: 'chip', list: lists.configs }, { key: 'project', label: 'Project', w: 170 }, { key: 'status', label: 'Status', w: 160, kind: 'status' }, { key: 'exec', label: 'Assigned to', w: 130 }, { key: 'city', label: 'City', w: 100, fmt: v => (!['', 'undefined', 'null'].includes(String(v ?? '').trim()) ? labelOf(lists.cities, String(v).trim()) : '–') }, { key: 'score', label: 'Score', w: 110, fmt: (v, row) => (typeof v === 'number' ? `${BAND_LABEL[row.scoreBand as ScoreBand] ?? ''} ${v}`.trim() : '–'), hasValue: row => typeof row.score === 'number' }, { key: 'created', label: 'Created', w: 110, kind: 'date' }],
    fields: [txt('name', 'Name'), txt('phone', 'Phone'), txt('email', 'Email'), listSel('source', 'Source', lists.sources), listSel('budgetRange', 'Budget', lists.budgetRanges, true), listSel('config', 'Config', lists.configs, true), listSel('project', 'Project', lists.projects), { key: 'status', label: 'Status', type: 'leadStatus' }, sel('exec', 'Assigned to', []), listSel('city', 'City', lists.cities, true)] },
  { id: 'visits', label: 'Site Visits', singular: 'Site Visit', kind: 'visit', prefix: 'V-', titleKey: 'lead', seed: [], statusKey: 'status', statusOpts: ids(lists.visitStatuses), statusLabels: labelMap(lists.visitStatuses),
    cols: [{ key: 'when', label: 'Date & time', w: 180, kind: 'datetime' }, { key: 'lead', label: 'Lead', w: 170 }, { key: 'project', label: 'Project', w: 170 }, { key: 'exec', label: 'Sales exec', w: 130 }, { key: 'status', label: 'Status', w: 120, kind: 'chip', list: lists.visitStatuses }, { key: 'calSync', label: 'Calendar', w: 150, fmt: value => (value === 'synced' ? 'Synced' : value === 'error' ? 'Calendar not connected' : value === '' ? 'Pending' : '—') }, { key: 'feedback', label: 'Feedback', w: 380 }],
    fields: [{ key: 'lead', label: 'Lead', type: 'lead' }, listSel('project', 'Project', lists.projects), when('when', 'Date & time', 'datetime'), sel('exec', 'Sales exec', []), listSel('status', 'Status', lists.visitStatuses), txt('feedback', 'Feedback')] },
  { id: 'payments', label: 'Collections', singular: 'Payment', kind: 'payment', prefix: 'PM-', titleKey: 'customer', seed: [], statusKey: 'status', statusOpts: [...D.PAYMENT_STATUS, LAPSED_STATUS],
    cols: [{ key: 'booking', label: 'Booking', w: 260 }, { key: 'customer', label: 'Customer', w: 160 }, { key: 'milestone', label: 'Milestone', w: 130, kind: 'chip', list: lists.milestones, charges: lists.chargeTypes }, { key: 'due', label: 'Due date', w: 110, kind: 'date' }, { key: 'amount', label: 'Amount, before GST', w: 130, kind: 'money', fmt: beforeGst }, { key: 'paid', label: 'Paid, before GST', w: 130, kind: 'money', fmt: beforeGst }, { key: 'status', label: 'Status', w: 100, kind: 'chip' }, { key: 'paidOn', label: 'Paid on', w: 110, kind: 'date' }, { key: 'mode', label: 'Mode', w: 80 }],
    fields: [txt('booking', 'Booking'), txt('customer', 'Customer'), listSel('milestone', 'Milestone', lists.milestones), when('due', 'Due date', 'date'), num('amount', 'Amount (₹)')] },
  ]
  const deals: Cfg = { id: 'deals', label: 'Deals', singular: 'Deal', kind: 'deal', prefix: 'D-', titleKey: 'customer', seed: [], statusKey: 'stage', statusOpts: ids(lists.dealStages), statusLabels: labelMap(lists.dealStages),
  cols: [{ key: 'id', label: 'Deal', w: 80 }, { key: 'customer', label: 'Customer', w: 170 }, { key: 'phone', label: 'Phone', w: 140, kind: 'phone' }, { key: 'email', label: 'Email', w: 220 }, { key: 'unit', label: 'Unit', w: 210 }, { key: 'project', label: 'Project', w: 170 }, { key: 'value', label: 'Value', w: 130, kind: 'money', fmt: v => inrShort(v) }, { key: 'stage', label: 'Stage', w: 130, kind: 'chip', list: lists.dealStages }, { key: 'exec', label: 'Exec', w: 130 }, { key: 'created', label: 'Created', w: 110, kind: 'date' }],
  fields: [txt('customer', 'Customer'), txt('phone', 'Phone (optional)'), txt('email', 'Email (optional)'), txt('unit', 'Unit'), listSel('project', 'Project', lists.projects), num('value', 'Value (₹)'), listSel('stage', 'Stage', lists.dealStages), sel('exec', 'Exec', [])] }
  return { cfgs, deals }
}
const DEFAULT_CFGS = buildCfgs(DEFAULT_LISTS)
const CFGS = DEFAULT_CFGS.cfgs
const DEALS = DEFAULT_CFGS.deals

function show(c: Col, row: Row) {
  const v = row[c.key]
  if (c.key === 'budget' && c.fmt) return c.fmt(v, row)
  // Config and budget read '–' when nobody filled them in (a zero budget is 'not set').
  if ((c.key === 'config' && isBlank(v)) || (c.kind === 'money' && !Number(v))) return '–'
  if (v === undefined || (v === '' && !c.fmt)) return '—'
  if (c.fmt) return c.fmt(v, row)
  if (c.kind === 'money') return inrShort(v)
  if (c.kind === 'date') return fmtDate(v)
  if (c.kind === 'datetime') return fmtDT(v)
  return String(v ?? '')
}
const dayIst = (v: unknown) => (typeof v === 'string' && v !== '' && !Number.isNaN(new Date(v).getTime()) ? istDate(v) : '')
// Columns that can show a lead's name, which may be its phone number.
const NAME_KEYS = new Set(['name', 'customer', 'lead', 'title'])
function cell(c: Col, row: Row) {
  if (c.kind === 'chip') {
    if (isBlank(row[c.key])) return <span className="muted">–</span>
    const id = String(row[c.key])
    if (c.charges && row.kind === 'charge') return <Chip v={paymentName(row, c.charges)} />
    // Admin-chosen colours win; otherwise the colour a status always had, keyed by its id so renaming a label does not change it.
    return <Chip v={labelOf(c.list ?? [], id)} color={c.list ? colorOf(c.list, id) ?? chipColor(id) : undefined} />
  }
  if (c.kind === 'tags') {
    const tags = (row.custom as Row | undefined)?.tags
    const ids: string[] = Array.isArray(tags) ? tags.filter((id: unknown): id is string => typeof id === 'string') : []
    return ids.length ? <TagChips ids={ids} items={c.list ?? []} /> : <span className="muted">—</span>
  }
  if (c.kind === 'status') return <StatusChip value={row[c.key]} />
  if (c.kind === 'phone' && row[c.key]) return <PhoneText value={row[c.key]} />
  return <span className={c.kind === 'num' || c.kind === 'money' ? 'num' : ''}>{NAME_KEYS.has(c.key) ? <NameText value={show(c, row)} /> : show(c, row)}</span>
}
function usePhone() {
  const query = '(max-width:600px)'
  const [phone, setPhone] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setPhone(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return phone
}
const NAV: { id: PageId; label: string; icon: typeof Users }[] = [
  { id: 'admin-console', label: 'Admin Console', icon: ShieldCheck },
  { id: 'my-day', label: 'My Day', icon: Sun },
  { id: 'collections-overview', label: 'Collections Overview', icon: Wallet },
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'command', label: 'Command centre', icon: LayoutDashboard },
  { id: 'leads', label: 'Leads', icon: Users },
  { id: 'deals', label: 'Deals', icon: Handshake },
  { id: 'inventory', label: 'Inventory', icon: Building2 },
  { id: 'visits', label: 'Site Visits', icon: CalendarCheck },
  { id: 'gre-desk', label: 'GRE Desk', icon: ConciergeBell },
  { id: 'payments', label: 'Collections', icon: Wallet },
  { id: 'tasks', label: 'Tasks', icon: CheckSquare },
  { id: 'bookings', label: 'Bookings', icon: BookMarked },
  { id: 'receivables', label: 'Receivables', icon: Receipt },
  { id: 'service', label: 'Service requests', icon: LifeBuoy },
  { id: 'payables', label: 'Bills and vendors', icon: ReceiptText },
  { id: 'commissions', label: 'Commissions', icon: HandCoins },
  { id: 'partners', label: 'Partners', icon: Network },
  { id: 'bank-cash', label: 'Bank and cash', icon: Landmark },
  { id: 'profitability', label: 'Profitability', icon: TrendingUp },
  { id: 'tax-registers', label: 'Tax registers', icon: FileSpreadsheet },
  { id: 'call-logs', label: 'Call logs', icon: PhoneCall },
  { id: 'meta', label: 'Meta Ads', icon: Target },
  { id: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
  { id: 'marketing', label: 'Marketing', icon: Megaphone },
  { id: 'approvals', label: 'Approvals', icon: ClipboardCheck },
  { id: 'team', label: 'Sales Team', icon: UserCog },
  { id: 'privacy', label: 'Privacy', icon: ShieldCheck },
  { id: 'legal', label: 'Legal', icon: Scale },
  { id: 'purchase', label: 'Purchase', icon: ShoppingCart },
  { id: 'construction', label: 'Construction', icon: HardHat },
  { id: 'templates', label: 'Templates', icon: FileText },
  { id: 'lead-statuses', label: 'Statuses & stages', icon: Tags },
  { id: 'rates', label: 'Rates', icon: Tags },
  { id: 'crm-settings', label: 'CRM Settings', icon: SlidersHorizontal },
  { id: 'settings', label: 'Settings', icon: SettingsIcon },
  { id: 'my-hr', label: 'My HR', icon: UserRound },
  { id: 'hr-employees', label: 'Employees', icon: Contact },
  { id: 'hr-recruitment', label: 'Recruitment', icon: UserPlus },
  { id: 'hr-attendance', label: 'Attendance & Leave', icon: CalendarClock },
  { id: 'hr-payroll', label: 'Payroll', icon: Banknote },
  { id: 'hr-performance', label: 'Performance', icon: Target },
  { id: 'hr-exits', label: 'Exits', icon: DoorOpen },
  { id: 'hr-settings', label: 'HR Settings', icon: SlidersHorizontal },
]

function useHash() {
  const get = () => location.hash.replace(/^#\/?/, '')
  const [h, setH] = useState(get)
  const accepted = useRef(h)
  useEffect(() => {
    const f = () => {
      const next = get()
      if (next === accepted.current) return setH(next)
      // A page with unsaved edits (leaveGuard) may ask first; if the user stays, put the previous hash back.
      const accept = () => { accepted.current = next; location.hash = '#/' + next; setH(next) }
      if (leaveGuardAllows(accept)) { accepted.current = next; setH(next) } else location.hash = '#/' + accepted.current
    }
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])
  return h
}

const GreDeskApp = lazy(() => import('./gre/GreDeskApp').then(module => ({ default: module.GreDeskApp }), reloadOnStale))
const go = (page: string) => { location.hash = '#/' + page }

// The payments export needs the cancelled bookings to say what is still owed.
function DataTab(props: DataSectionProps) {
  const bookings = useCollection('crm_bookings', 'all', () => [], props.isAdmin)
  return <DataSection {...props} bookings={bookings.rows} />
}

export default function App({ email, onSignOut, onLinkGoogle, passwordOnly, onSetOwnLogin }: { email: string; onSignOut: () => Promise<void>; onLinkGoogle: (() => Promise<boolean>) | null; passwordOnly: boolean; onSetOwnLogin: (username: string, password: string) => Promise<string> }) {
  const hash = useHash()
  const { data: documents, update: updateDocument, status: syncStatus, toast, toastAction, toastKind, notify, need, loading, loadFailed, retry, noRole, settingsLoading } = useSharedDocuments()
  const accessData = documents.access
  const [menu, setMenu] = useState(false)
  const [ownLogin, setOwnLogin] = useState(false)
  const [devices, setDevices] = useState(false)
  const [navOpen, setNavOpen] = useState(false)
  const [railOpen, setRailOpen] = useState(false) // tablet (601-1100px): the side menu is an icon rail that expands over the content
  const [wsOpen, setWsOpen] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const wsRef = useRef<HTMLDivElement>(null)
  const [newOn, setNewOn] = useState<string | null>(null)
  const [scheduling, setScheduling] = useState<{ lead?: Row; kind?: 'site_visit' } | null>(null)
  const [pending, setPending] = useState<{ kind: 'lead' | 'deal'; record: Row; to: string; done: () => void } | null>(null)
  const [localStore, setLocalStore] = useState<Record<string, Row[]>>(() => Object.fromEntries([...CFGS, DEALS].map(c => [c.id, c.seed])))
  const everything = useMemo<Record<string, Row[]>>(() => {
    const merged = { ...localStore, ...Object.fromEntries(RECORD_IDS.map(id => [id, RECORD_STORES[id].merge(documents[id])])) }
    return merged
  }, [localStore, documents])
  // Archived leads stay in the database but are hidden from every list, count and reminder; only admin can open or list them.
  const archivedLeads = useMemo(() => everything.leads.filter(isArchived), [everything])
  const archivedIds = useMemo(() => new Set(archivedLeads.map(lead => String(lead.id))), [archivedLeads])
  const store = useMemo<Record<string, Row[]>>(() => ({ ...everything, leads: everything.leads.filter(lead => !isArchived(lead)), tasks: everything.tasks.filter(task => task.archived !== 1 && !archivedIds.has(String(task.leadId))) }), [everything, archivedIds])
  const { mode: colorMode, setMode: setColorMode } = useColorMode()
  useEffect(() => { applyAppearance(documents.appearance) }, [documents.appearance])
  // Any navigation, however triggered, closes the mobile More menu.
  useEffect(() => { setNavOpen(false); setWsOpen(false); setRailOpen(false) }, [hash])
  useEffect(() => {
    if (!wsOpen) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setWsOpen(false) }
    const onDown = (event: MouseEvent) => { if (!wsRef.current?.contains(event.target as Node)) setWsOpen(false) }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onDown)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown) }
  }, [wsOpen])
  const updateAccess = useMemo(() => (change: (data: typeof accessData) => typeof accessData) => updateDocument('access', change), [updateDocument])
  const directory = useMemo(() => buildDirectory(accessData), [accessData])
  const user = directory.users.find(u => u.email === email && u.status !== 'Deactivated') ?? null
  const crmSettings = documents.crm_settings
  const built = useMemo(() => buildCfgs(crmSettings.lists, crmSettings.finance), [crmSettings.lists, crmSettings.finance])
  // Admin-set permissions decide which built-in roles are limited to their own records.
  const role = user ? withPermissions(roleForUser(directory, user), crmSettings.permissions) : null
  const lastUser = useRef('')
  useEffect(() => {
    if (!user || !role || lastUser.current === user.email) return
    lastUser.current = user.email
    logEvent('login', { email: user.email, name: user.name, role: role.label, detail: 'Google sign-in' })
  }, [user, role])
  usePresence(user && role ? user.email : null)
  const signOut = () => {
    if (user && role) logEvent('logout', { email: user.email, name: user.name, role: role.label, detail: 'Sign out' })
    setMenu(false)
    void onSignOut()
  }
  const awaitingFirstSync = syncStatus.lastSynced === null
  // Limits wait for the admin's settings; a session call that fails signs nobody out.
  useSession(Boolean(user && role), () => (awaitingFirstSync ? null : crmSettings.security), signOut)
  // A closed account takes its unsent site entries with it.
  useEffect(() => { if (noRole || directory.users.some(row => row.email === email && row.status === 'Deactivated')) void clearConstructionDrafts(email).catch(() => {}) }, [noRole, email, directory])
  if (!user || !role || noRole || settingsLoading) return <><NoAccess email={email} loading={!noRole && (awaitingFirstSync || settingsLoading)} onSignOut={signOut} /><SyncNotice status={syncStatus} toast={toast} action={toastAction} kind={toastKind} /></>
  const page = resolveLegacyPage(hash && hash !== 'login' ? hash : role.home)
  const settingsTabs = settingsTabsFor(role)
  const staff: Staff[] = pickableStaff(directory.users)
  const EN = staff.map(person => person.name)
  const baseCfg = [...built.cfgs, built.deals].find(c => c.id === page.split('/')[0])
  const cfg = baseCfg && withExecs(baseCfg, staff)
  const known = isPageId(page.split('/')[0])
  const allowed = known && (page.split('/')[0] === 'settings' ? settingsTabs.length > 0 : ['meta', 'whatsapp', 'marketing'].includes(page.split('/')[0]) ? canOpenMarketing(role, crmSettings.permissions) : canView(role, page.split('/')[0] as PageId))
  const homeLabel = PAGE_LABELS[role.home]
  const needs = pageNeeds(page.startsWith('settings') ? `settings/${page.split('/')[1] ?? settingsTabs[0]?.id}` : page.split('/')[0])
  need(needs)
  const recordsLoading = loading(needs)
  const unavailable = allowed && loadFailed?.(needs)
  // The lists and Tasks draw their own skeleton; other pages must not read or check against rows that are not there yet.
  const waiting = allowed && recordsLoading && !(cfg && !page.split('/')[1]) && page !== 'tasks'
  const navItems = (ids: PageId[]) => NAV.filter(n => ids.includes(n.id) && n.id !== role.home && canView(role, n.id))
  const workspace = [...navItems(['dashboard', 'command', 'leads', 'deals', 'inventory', 'visits', 'gre-desk', 'payments', 'bookings', 'receivables', 'service', 'tasks', 'call-logs', 'approvals', 'team', 'privacy', 'legal', 'purchase', 'construction']), ...(canOpenMarketing(role, crmSettings.permissions) ? NAV.filter(n => (n.id === 'meta' || n.id === 'whatsapp' || n.id === 'marketing') && n.id !== role.home) : [])]
  const financeNav = navItems(FINANCE_PAGES)
  // Finance settings live in CRM Settings, which only admin opens.
  const openFinanceSettings = (section: string) => (role.id === 'admin' ? () => go('settings/crm/' + section) : undefined)
  const hrNav = navItems(['my-hr', 'hr-employees', 'hr-recruitment', 'hr-attendance', 'hr-payroll', 'hr-performance', 'hr-exits', 'hr-settings'])
  const admin = role.home !== 'settings' && settingsTabs.length ? NAV.filter(n => n.id === 'settings') : []
  const homeNav = NAV.find(n => n.id === role.home)!
  const tabIds: string[] = tabsFor(role)
  const tabItems = tabIds.slice(1).map(id => NAV.find(n => n.id === id)!)
  const link = (n: typeof NAV[number]) => <a key={n.id} href={'#/' + n.id} className={'nav' + (pageBase === n.id ? ' on' : '')} title={n.label} aria-label={n.label} aria-current={pageBase === n.id ? 'page' : undefined}><n.icon size={16} /><span className="nav-l">{n.label}</span></a>
  const actionsFor = (id: string): RowActions => {
    if (isRecordId(id)) {
      const recordStore = RECORD_STORES[id]
      return { add: row => { updateDocument(id, doc => recordStore.add(doc, row)); if (id === 'leads' && (canCreate(role, 'tasks') || canCreate(role, 'visits'))) setScheduling({ lead: row }) }, patch: (rowId, changes) => updateDocument(id, doc => recordStore.patch(doc, rowId, changes)), remove: rowId => updateDocument(id, doc => recordStore.remove(doc, rowId)), patchMany: (ids, changes) => updateDocument(id, doc => ids.reduce((next, rowId) => recordStore.patch(next, rowId, changes), doc)), patchEach: items => updateDocument(id, doc => items.reduce((next, item) => recordStore.patch(next, item.id, item.changes), doc)) }
    }
    const update = (f: (rows: Row[]) => Row[]) => setLocalStore(s => ({ ...s, [id]: f(s[id]) }))
    return { add: row => update(rows => [row, ...rows]), patch: (rowId, changes) => update(rows => rows.map(r => r.id === rowId ? { ...r, ...changes } : r)), remove: rowId => update(rows => rows.filter(r => r.id !== rowId)) }
  }
  const [pageBase, pageParam, settingsSub] = page.split('/')
  const settingsTab = pageBase === 'settings' ? (pageParam ? settingsTabs.find(tab => tab.id === pageParam) : settingsTabs[0]) : undefined
  const leadsDocument = documents.lead_settings
  const orderedStatuses = orderStatuses(leadsDocument.statuses, groupNames(leadsDocument))
  const patchLead = (id: string, changes: Row) => updateDocument('leads', doc => RECORD_STORES.leads.patch(doc, id, changes))
  const author = { email: user.email, name: user.name }
  const askChange = (kind: 'lead' | 'deal', record: Row, to: string) => new Promise<void>(done => setPending({ kind, record, to, done }))
  const changeLeadStatus = (lead: Row, nextId: string) => resolveStatus(lead.status, orderedStatuses).id === nextId || !orderedStatuses.some(status => status.id === nextId) ? Promise.resolve() : askChange('lead', lead, nextId)
  const patchDeal = (id: string, changes: Row) => updateDocument('deals', doc => RECORD_STORES.deals.patch(doc, id, changes))
  const changeDealStage = (deal: Row, nextStage: string) => deal.stage === nextStage || !crmSettings.lists.dealStages.some(stage => stage.id === nextStage) ? Promise.resolve() : askChange('deal', deal, nextStage)
  const closePending = () => { pending?.done(); setPending(null) }
  const savePending = async (note: string, loss: LossChoice | null) => {
    if (!pending) return
    if (pending.kind === 'lead') await applyStatusChange({ lead: pending.record, nextId: pending.to, note, loss, lists: crmSettings.lists, statuses: orderedStatuses, author, patchLead, notify })
    if (pending.kind === 'lead' && orderedStatuses.find(status => status.id === pending.to)?.schedulesVisit && !hasOpenVisit(pending.record, store.visits)) { setScheduling({ lead: pending.record, kind: 'site_visit' }); notify('Pick a time to schedule the site visit') }
    else if (pending.kind === 'deal') await applyStageChange({ deal: pending.record, nextStage: pending.to, note, lists: crmSettings.lists, author, patchDeal, notify })
    closePending()
  }
  const roleOf = (email: string, name: string) => {
    const person = (email ? findUser(directory, email) : undefined) ?? directory.users.find(item => item.name === name)
    return person ? roleForUser(directory, person).label : ''
  }
  const schedule = (input: ScheduleInput) => {
    const built = buildScheduledRow(input, Date.now(), crmSettings.scheduling)
    if ('error' in built) return notify(built.error)
    actionsFor(built.table).add(built.row)
    if (input.leadId) void createActivity({ leadId: input.leadId, kind: 'system', body: scheduleNote(input, crmSettings.scheduling), authorEmail: user.email, authorName: user.name })
    notify('Scheduled')
  }
  const hrEnv: HrEnv = { user: author, role, isHr: role.id === 'admin' || role.id === 'hr', settings: documents.hr_settings, updateSettings: change => updateDocument('hr_settings', change), directory, notify, store }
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
    notify,
    patchLead,
    changeLeadStatus,
    patchDeal,
    changeDealStage,
    schedule,
    staffNames: EN,
  }
  const inventory = buildInventoryValue({ documents, updateDocument, store, role, user: author, notify, crm: crmSettings })
  const reassignLeads = (fromId: string, toId: string) => updateDocument('leads', doc => RECORD_STORES.leads.merge(doc).filter(lead => resolveStatus((lead as Row).status, orderedStatuses).id === fromId).reduce((next, lead) => RECORD_STORES.leads.patch(next, (lead as Row).id, { status: toId }), doc))
  const recordConfig = isRecordModule(pageBase) ? RECORD_CONFIGS[pageBase] : undefined
  const openableRows = recordConfig ? (recordConfig.module === 'leads' && role.id === 'admin' ? everything.leads : store[recordConfig.module]) : []
  const openRecord = recordConfig && pageParam ? scopeRows(role, recordConfig.module, openableRows).find(row => row.id === decodeURIComponent(pageParam)) : undefined
  // Admin opens the desk full-screen like the tablet; Lock desk and Back to CRM both return to the CRM.
  if (allowed && page === 'gre-desk' && role.id === 'admin') return <Suspense fallback={null}><GreDeskApp onSignOut={signOut} onExit={() => go('dashboard')} /></Suspense>
  return (<CrmSettingsContext.Provider value={crmSettings}><CrmContext.Provider value={crm}>
    <div className={'app' + (openRecord ? ' in-record' : '')}>
      {railOpen && <div className="rail-bd" onClick={() => setRailOpen(false)} />}
      <aside className={'side' + (navOpen ? ' open' : '') + (railOpen ? ' rail-open' : '')}>
        <button type="button" className="ico rail-toggle" aria-label={railOpen ? 'Collapse menu' : 'Expand menu'} aria-expanded={railOpen} onClick={() => setRailOpen(open => !open)}><Menu size={18} /></button>
        <div className="ws-wrap" ref={wsRef}>
          <button type="button" className="ws" aria-haspopup="menu" aria-expanded={wsOpen} onClick={() => setWsOpen(o => !o)}><Logo /><span>{documents.appearance.workspaceName}</span><ChevronDown size={14} /></button>
          {wsOpen && <div className="menu menu-down" role="menu">
            <button type="button" role="menuitem" className="menu-i" onClick={() => { setWsOpen(false); go('my-hr') }}><span>My profile</span></button>
            {canView(role, 'settings') && <button type="button" role="menuitem" className="menu-i" onClick={() => { setWsOpen(false); go('settings') }}><span>Settings</span></button>}
            <button type="button" role="menuitem" className="menu-i" onClick={() => { setWsOpen(false); setLeaving(true) }}><span>Sign out</span></button>
          </div>}
        </div>
        <NotificationBell email={email} notify={notify} onOpen={() => setNavOpen(false)} />
        <nav onClick={() => setNavOpen(false)}>
          <div className="nav-h">Home</div>
          {link(homeNav)}
          <div className="nav-h">Workspace</div>
          {workspace.map(link)}
          {financeNav.length > 0 && <div className="nav-h">Finance</div>}
          {financeNav.map(link)}
          {hrNav.length > 0 && <div className="nav-h">HR</div>}
          {hrNav.map(link)}
          {admin.length > 0 && <div className="nav-h">Admin</div>}
          {admin.map(link)}
        </nav>
        <div className="me-wrap">
          {menu && <div className="menu">
            <div className="nav-h">Theme</div>
            <div className="menu-mode"><ModeSwitch mode={colorMode} onModeChange={setColorMode} /></div>
            {onLinkGoogle && <button className="menu-i" onClick={() => { setMenu(false); void onLinkGoogle().then(ok => notify(ok ? 'Google account connected' : "Couldn't connect Google account")) }}><span>Connect Google account</span></button>}
            <button className="menu-i" onClick={() => { setMenu(false); setDevices(true) }}><span>Signed-in devices</span></button>
            {role.id === 'admin' && <button className="menu-i" onClick={() => { setMenu(false); setOwnLogin(true) }}><span>{passwordOnly ? 'Change username or password' : 'Set username and password'}</span></button>}
          </div>}
          <div className="me">
            <span className="av">{initials(role.person)}</span>
            <div><b>{role.person}</b><Chip v={role.label} /></div>
            <button className="ico" title="Theme" aria-label="Theme" onClick={() => setMenu(m => !m)}>{menu ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</button>
          </div>
          <button className="btn wide" onClick={() => setLeaving(true)}><LogOut size={14} />Sign out</button>
        </div>
      </aside>
      {leaving && <SignOutCheck email={email} onSignOut={signOut} onCancel={() => setLeaving(false)} />}
      <main className="main">
        <div className="global-search"><GlobalSearch /></div>
        {unavailable ? <><TopBar title={PAGE_LABELS[pageBase as PageId]} /><div className="pad"><RetryError message="Couldn't load these records." onRetry={retry} /></div></> : waiting ? <><TopBar title={PAGE_LABELS[pageBase as PageId]} /><div className="pad"><SkeletonRows /></div></> : <>
        {!known && <EmptyState message="This page does not exist." action={{ label: `Back to ${homeLabel}`, onClick: () => go(role.home) }} />}
        {known && !allowed && <AccessDenied homeLabel={homeLabel} onHome={() => go(role.home)} />}
        {allowed && page === 'my-day' && <MyDay store={store} role={role} />}
        {allowed && page === 'collections-overview' && <CollectionsOverview store={store} onOpenCollections={() => go('payments')} />}
        {allowed && page === 'command' && <CommandCentre store={{ leads: scopeRows(role, 'leads', store.leads), deals: scopeRows(role, 'deals', store.deals), visits: scopeRows(role, 'visits', store.visits), tasks: scopeRows(role, 'tasks', store.tasks) }} staff={staff} email={user.email} roleId={role.id} />}
        {allowed && page === 'dashboard' && <Dashboard store={store} mine={{ leads: scopeRows(role, 'leads', store.leads), visits: scopeRows(role, 'visits', store.visits), tasks: scopeRows(role, 'tasks', store.tasks) }} showTeam={canView(role, 'hr-performance')} notify={notify} />}
        {allowed && recordConfig && pageParam && !openRecord && (openableRows.some(row => row.id === decodeURIComponent(pageParam)) ? <AccessDenied homeLabel={homeLabel} onHome={() => go(role.home)} /> : <EmptyState message="This record was not found. It may have been removed." action={{ label: `Back to ${recordConfig.plural}`, onClick: () => go(page) }} />)}
        {allowed && page === 'inventory' && <Inventory units={inventory.units} rates={inventory.rates} statuses={crmSettings.lists.unitStatuses} siteMapPath={crmSettings.inventory.siteMapPath} actions={{ assignVillaType: inventory.assignVillaType, setTrack: inventory.setTrack, role: role.id, canEditPricing: inventory.canEditPricing, userEmail: user.email.toLowerCase() }} onOpen={id => go('inventory/' + encodeURIComponent(id))} />}
        {allowed && pageBase === 'inventory' && pageParam && (() => {
          const unit = inventory.units.find(item => item.id === decodeURIComponent(pageParam))
          if (!unit) return <EmptyState message="This villa was not found." action={{ label: 'Back to Inventory', onClick: () => go('inventory') }} />
          return <UnitCostSheet key={unit.id} unit={unit} rates={inventory.rates} leads={store.leads as Lead[]} clubCandidates={inventory.units.filter(other => other.id !== unit.id && other.project === unit.project && !other.plot1 && idsWhere(crmSettings.lists.unitStatuses, item => item.bookable).includes(other.status))} statuses={crmSettings.lists.unitStatuses} canChangeStatus={inventory.canChangeStatus} canEditPricing={inventory.canEditPricing} canBook={inventory.canBook} onStatus={status => inventory.setStatus(unit.id, status)} onPricing={patch => inventory.patchPricing(unit.id, patch)} onBook={leadId => { inventory.bookUnit(unit.id, leadId).catch(() => notify("Couldn't book the villa. Check your connection and try again.")) }} onClub={otherId => { inventory.clubPlots(unit.id, otherId); go('inventory') }} onBack={() => go('inventory')} />
        })()}
        {allowed && recordConfig && openRecord && <RecordPage key={openRecord.id} record={openRecord} config={recordConfig} canAssign={seesAllRecords(role, recordConfig.module) && canCreate(role, recordConfig.module)} staff={staff} onBack={() => go(recordConfig.module)} convert={recordConfig.module === 'leads' && inventory.canBook ? { units: inventory.bookableUnits, onBook: unitId => inventory.bookUnit(unitId, openRecord.id) } : undefined} leads={store.leads} onArchive={recordConfig.module === 'leads' && role.id === 'admin' && !isArchived(openRecord) ? async () => { await actionsFor('leads').patch(openRecord.id, { archived: 1, archivedAt: new Date().toISOString(), archivedBy: user.email }); logAudit('record_archived', `lead ${openRecord.id} ${openRecord.name}`); go('leads') } : undefined} onRestore={recordConfig.module === 'leads' && role.id === 'admin' && isArchived(openRecord) ? async () => { await actionsFor('leads').patch(openRecord.id, { archived: 0, archivedAt: '', archivedBy: '' }); logAudit('record_restored', `lead ${openRecord.id} ${openRecord.name}`) } : undefined} />}
        {allowed && cfg && !pageParam && <ObjectView key={cfg.id} cfg={cfg} staff={staff} leads={scopeRows(role, 'leads', store.leads)} archivedLeads={scopeRows(role, 'leads', archivedLeads)} email={user.email} loading={Boolean(recordsLoading)} tasks={store.tasks} visits={store.visits} role={role} rows={scopeRows(role, cfg.id as PageId, store[cfg.id])} archivedRows={cfg.id === 'leads' && role.id === 'admin' ? archivedLeads : undefined} actions={actionsFor(cfg.id)} startOpen={newOn === cfg.id} onModalClosed={() => setNewOn(null)} />}
        {allowed && page === 'approvals' && <ApprovalsPage />}
        {allowed && pageBase === 'privacy' && <Privacy key={pageParam} email={user.email} roleId={role.id} roles={directory.roles.map(item => ({ id: item.id, label: item.label }))} />}
        {allowed && page === 'legal' && <LegalPage roleId={role.id} email={user.email} staff={staff.map(person => ({ ...person, roleId: directory.users.find(row => row.email.trim().toLowerCase() === person.email)?.roleId }))} roles={directory.roles.map(item => ({ id: item.id, label: item.label }))} />}
        {allowed && pageBase === 'purchase' && <PurchasePage notify={notify} />}
        {allowed && pageBase === 'construction' && <ConstructionScreen email={user.email} isAdmin={role.id === 'admin'} staff={staff} roles={directory.roles.map(item => ({ id: item.id, label: item.label }))} />}
        {allowed && page === 'tasks' && <Tasks leads={store.leads} staffNames={EN} loading={Boolean(recordsLoading)} tasks={scopeRows(role, 'tasks', store.tasks)} visits={scopeRows(role, 'visits', store.visits)} email={user.email} staff={staff} roles={directory.roles.map(item => ({ id: item.id, label: item.label }))} teamTasks={store.tasks.filter(task => (task.teamEmails as unknown as string[] | undefined)?.includes(user.email.toLowerCase()))} archivedTasks={scopeRows(role, 'tasks', everything.tasks.filter(task => task.archived === 1))} role={role} actions={{ patchLead: (id, changes) => patchLead(id, changes), patchTask: (id, changes) => actionsFor('tasks').patch(id, changes), patchVisit: (id, changes) => actionsFor('visits').patch(id, changes), checkIn: (id, place) => checkInVisit(id, user.email, place), onNew: canCreate(role, 'tasks') ? () => setScheduling({}) : undefined }} />}
        {allowed && isHrPage(pageBase) && <HrRouter page={pageBase} param={hrParam(page)} env={hrEnv} />}
        {allowed && pageBase === 'bookings' && <Bookings />}
        {allowed && pageBase === 'receivables' && <Receivables />}
        {allowed && pageBase === 'service' && <ServiceRequests />}
        {allowed && pageBase === 'payables' && <PayablesPage />}
        {allowed && pageBase === 'commissions' && <Commissions onOpenSettings={openFinanceSettings('commission')} canAct={mayFinance(role.id, 'commission', crmSettings.finance)} />}
        {allowed && pageBase === 'partners' && <PartnersPage roleId={role.id} leads={store.leads} notify={notify} />}
        {allowed && pageBase === 'bank-cash' && <BankCash onOpenSettings={openFinanceSettings('finance')} canAct={mayFinance(role.id, 'bankImport', crmSettings.finance)} />}
        {allowed && pageBase === 'profitability' && <Profitability onOpenSettings={openFinanceSettings('finance')} />}
        {allowed && pageBase === 'tax-registers' && <TaxRegisters />}
        {allowed && page === 'call-logs' && <CallLogs role={role} email={user.email} />}
        {allowed && pageBase === 'meta' && <MetaHub key={pageParam ?? ''} initialTab={pageParam} isAdmin={role.id === 'admin'} save={change => updateDocument('crm_settings', change)} notify={notify} />}
        {allowed && page === 'marketing' && <MarketingPage notify={notify} />}
        {allowed && page === 'whatsapp' && <WhatsApp notify={notify} leadNames={Object.fromEntries(scopeRows(role, 'leads', store.leads).map(lead => [String(lead.id), String(lead.name ?? '')]))} templates={documents.templates.templates} statuses={orderedStatuses.map(status => ({ id: status.id, label: status.label }))} canBulk={canOpenMarketing(role, crmSettings.permissions)} />}
        {allowed && page === 'team' && <Team store={store} names={EN} />}
        {allowed && pageBase === 'settings' && <SettingsPage tabs={settingsTabs} active={settingsTab?.id ?? ''} onTab={id => go('settings/' + id)}>
          {!settingsTab && <AccessDenied homeLabel={homeLabel} onHome={() => go(role.home)} />}
          {settingsTab?.id === 'users' && <AdminConsole store={store} directory={directory} currentEmail={user.email} onChange={updateAccess} sync={syncStatus} />}
          {settingsTab?.id === 'statuses' && <LeadStatuses leads={store.leads} onChange={mutation => updateDocument('lead_settings', mutation)} onReassign={reassignLeads} />}
          {settingsTab?.id === 'templates' && <Templates onChange={mutation => updateDocument('templates', mutation)} onSettingsChange={mutation => updateDocument('lead_settings', mutation)} />}
          {settingsTab?.id === 'rates' && <RatesPage value={inventory.ratesDoc} onSave={rates => void inventory.saveRates(rates)} />}
          {settingsTab?.id === 'crm' && <CrmSettingsPage section={settingsSub ?? ''} onSection={id => go('settings/crm/' + id)} settings={crmSettings} save={change => updateDocument('crm_settings', change)} notify={notify} canManageMarketing={canOpenMarketing(role, crmSettings.permissions)} isAdmin={role.id === 'admin'} roles={directory.roles.map(item => ({ id: item.id, label: item.label }))} people={directory.users.filter(u => u.status !== 'Deactivated' && u.roleId !== 'gre-desk').map(u => ({ email: u.email.trim().toLowerCase(), name: u.name }))} leadStatuses={orderedStatuses.map(item => ({ id: item.id, label: item.label }))} rates={inventory.rates} saveRates={inventory.saveRates} />}
          {settingsTab?.id === 'appearance' && <Settings directory={directory} appearance={documents.appearance} onAppearanceChange={changes => updateDocument('appearance', doc => ({ ...doc, ...changes }))} mode={colorMode} onModeChange={setColorMode} />}
          {settingsTab?.id === 'activity' && <ActivityTab />}
          {settingsTab?.id === 'data' && <DataTab finance={crmSettings.finance} isAdmin={role.id === 'admin'} leads={store.leads as Lead[]} deals={store.deals as Deal[]} payments={store.payments as Payment[]} lists={crmSettings.lists} statuses={orderedStatuses} notify={notify} leadImport={{ staff, importer: author, defaultStatus: orderedStatuses[0]?.id ?? DEFAULT_STATUS_ID, newId: () => newId('L-'), onImport: rows => updateDocument('leads', doc => { let next = doc; for (const row of rows) next = RECORD_STORES.leads.add(next, row); return next }) }} />}
        </SettingsPage>}
        </>}
      </main>
      <nav className="tabbar">
        {[{ ...homeNav, label: 'Home' }, ...tabItems].map(n => <a key={n.id} href={'#/' + n.id} className={!navOpen && pageBase === n.id ? 'on' : ''} onClick={() => setNavOpen(false)}><n.icon size={20} />{n.label}</a>)}
        <button className={navOpen || !tabIds.includes(pageBase) ? 'on' : ''} onClick={() => setNavOpen(o => !o)}><Menu size={20} />More</button>
      </nav>
    </div>
    {scheduling && <ScheduleModal initialKind={scheduling.kind} lead={scheduling.lead && { id: scheduling.lead.id, name: scheduling.lead.name, project: scheduling.lead.project, exec: scheduling.lead.exec }} staffNames={EN} lockExec={role.ownOnly ? user.name : undefined} onClose={() => { if (scheduling.kind) notify('No visit scheduled yet'); setScheduling(null) }} onSave={input => { setScheduling(null); schedule(input) }} />}
    {pending && <StatusChangeModal title={pending.kind === 'lead' ? 'Update status' : 'Update stage'} required={pending.kind === 'lead'} from={pending.kind === 'lead' ? <StatusChip value={pending.record.status} /> : <Chip v={String(pending.record.stage)} />} to={pending.kind === 'lead' ? <StatusChip value={pending.to} /> : <Chip v={pending.to} />} onSave={savePending} onCancel={closePending} lossReasons={pending.kind === 'lead' && asksLossReason(orderedStatuses.find(status => status.id === pending.to), crmSettings.lists) ? lossReasonOptions(crmSettings.lists) : undefined} competitors={competitorOptions(crmSettings.lists)} />}
    {devices && <Dialog title="Signed-in devices" onClose={() => setDevices(false)} dirty={false}><SessionsPanel people={role.id === 'admin' ? directory.users.filter(person => person.email !== email).map(person => ({ email: person.email, name: person.name || person.email })) : []} /></Dialog>}
    {ownLogin && <OwnLoginDialog title={passwordOnly ? 'Change username or password' : 'Set username and password'} onSave={onSetOwnLogin} onClose={saved => { setOwnLogin(false); if (saved) notify('Username and password saved') }} />}
    <SyncNotice status={syncStatus} toast={toast} action={toastAction} kind={toastKind} />
    <UpdateBar />
  </CrmContext.Provider></CrmSettingsContext.Provider>)
}

// One component per column, so each keeps its own "Load more" place.
function BoardColumn({ stage, label, color, cards, editable, onMove, onOpen }: { stage: string; label: string; color?: string; cards: Row[]; editable: boolean; onMove: (id: string, stage: string) => void; onOpen: (card: Row) => void }) {
  const paged = useVisibleRows(cards)
  return (
    <div className="col" onDragOver={e => e.preventDefault()} onDrop={e => { if (editable) onMove(e.dataTransfer.getData('id'), stage) }}>
      <div className="col-h"><Chip v={label} color={color ?? chipColor(stage)} /><span className="count">{cards.length}</span><span className="sum">{inrShort(cards.reduce((s, c) => s + c.value, 0))}</span></div>
      {paged.visible.map(c => (
        <div key={c.id} className="card" draggable={editable} onDragStart={e => e.dataTransfer.setData('id', c.id)} onClick={() => onOpen(c)}>
          <div className="card-t">{c.unit}</div>
          <div className="card-s"><NameText value={c.customer} /></div>
          <div className="card-f"><b>{inrShort(c.value)}</b><span className="av sm" title={c.exec}>{initials(c.exec)}</span></div>
        </div>
      ))}
      <LoadMore {...paged} />
    </div>
  )
}

function ObjectView({ cfg, staff, email, leads, archivedLeads = [], loading, tasks, visits, role, rows: liveRows, archivedRows = [], actions, startOpen, onModalClosed }: { leads: Row[]; archivedLeads?: Row[]; archivedRows?: Row[]; cfg: Cfg; staff: Staff[]; email: string; loading: boolean; tasks: Row[]; visits: Row[]; role: Role; rows: Row[]; actions: RowActions; startOpen: boolean; onModalClosed: () => void }) {
  const { lists, leadViews, fields: customDefs, assignment } = useCrmSettings()
  const reasonRef = useRef('')
  const [reason, setReason] = useState('')
  const customEntity = cfg.id === 'inventory' ? 'units' : cfg.id
  const customCols = useMemo(() => customListColumns(customDefs, customEntity, role.id, lists), [customDefs, customEntity, role.id, lists])
  const [showArchived, setShowArchived] = useState(false)
  const baseRows = showArchived ? archivedRows : liveRows
  const bookings = useCollection('crm_bookings', `${role.id}|${email}`, () => ownerFilter(role.id, email), cfg.id === 'payments')
  // A text, so the rows keep their identity until a booking is cancelled or restored.
  const lapsedIds = bookings.rows.filter(booking => isLapsed(booking as Record<string, unknown>)).map(booking => String(booking.id)).join('\n')
  const rows = useMemo(() => {
    const off = lapsedIds.split('\n').filter(Boolean).map(id => ({ id, status: 'cancelled' }))
    const seen = off.length ? baseRows.map(row => (isClosed(row) || withoutLapsed([row], off).length ? row : { ...row, status: LAPSED_STATUS })) : baseRows
    return withCustomColumns(seen, customCols)
  }, [baseRows, customCols, lapsedIds])
  const filterDefs = useMemo(() => customFilterDefs(customDefs, customEntity, role.id), [customDefs, customEntity, role.id])
  const [customFilter, setCustomFilter] = useState<Record<string, string>>({})
  const allCols: Col[] = useMemo(() => [...cfg.cols, ...(cfg.id === 'leads' ? SOURCE_COLUMNS : []), ...customCols.map(({ key, label, w, def, lists: allLists }): Col => (def.id === 'tags' && def.type === 'multiselect' ? { key, label, w, kind: 'tags', list: itemsOfList(allLists, def.listId) as ConfigItem[] } : { key, label, w }))], [cfg, customCols])
  const [q, setQ] = useState('')
  const [status, setStatus] = useState('')
  const [sort, setSort] = useState<{ k: string; d: 1 | -1 } | null>(null)
  const [open, setOpen] = useState<Row | null>(null)
  const { statuses, changeDealStage, changeLeadStatus, notify } = useCrm()
  const maskPhones = usePhoneMasked()
  const [modal, setModal] = useState(startOpen)
  const editable = canCreate(role, cfg.id as PageId)
  const closeModal = () => { setModal(false); onModalClosed() }
  const [removal, setRemoval] = useState<{ title: string; body: string; label: string; run: () => void } | null>(null)
  const openCard = (r: Row) => { if (isRecordModule(cfg.id)) location.hash = recordHash(cfg.id, r.id); else setOpen(r) }
  const toggleSort = (key: string) => setSort(s => s?.k === key ? (s.d === 1 ? { k: key, d: -1 } : null) : { k: key, d: 1 })
  const onEnter = (action: () => void) => (event: React.KeyboardEvent) => { if (event.key === 'Enter' && event.target === event.currentTarget) { event.preventDefault(); action() } }
  const phone = usePhone()
  // Deals: Kanban on desktop, a stage chip row plus cards on phones; the user's own choice is remembered.
  const modeKey = `sterlitee.deals-mode.${email}`
  const [mode, setModeState] = useState<'table' | 'board'>(() => { let saved; try { saved = cfg.id === 'deals' && typeof localStorage !== 'undefined' ? localStorage.getItem(modeKey) : null } catch { /* blocked storage: use the default */ } return saved === 'board' || saved === 'table' ? saved : cfg.id === 'deals' && !phone ? 'board' : 'table' })
  const setMode = (next: 'table' | 'board') => { setModeState(next); try { localStorage.setItem(modeKey, next) } catch { /* private mode: the choice just isn't remembered */ } }
  const isLeads = cfg.id === 'leads'
  const [view, setView] = useState<LeadViewId | ''>('')
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [choices, setChoices] = useState<ColumnChoices>(() => ({ ...(cfg.id === 'leads' ? SOURCE_COLUMNS_HIDDEN : {}), ...loadChoices(email, cfg.id) }))
  const [pickColumns, setPickColumns] = useState(false)
  const columnsPanel = useRef<HTMLDivElement>(null)
  useDismiss(columnsPanel, () => setPickColumns(false), { active: pickColumns })
  const [bulk, setBulk] = useState<{ kind: BulkKind; detail: string; run: () => void | Promise<void> } | null>(null)
  const bulkSave = useSubmit()
  const viewContext = useMemo(() => buildLeadViewContext({ email, today: istToday(), tasks, visits, doneVisitStatuses: idsWhere(lists.visitStatuses, item => item.state === 'done'), isFinal: lead => resolveStatus(lead.status, statuses).status?.isFinal === true, neglectedDays: leadViews.neglected.days, isReactivatable: lead => resolveStatus(lead.status, statuses).status?.reactivatable === true, leads: role.id === 'admin' ? leads : undefined }), [email, tasks, visits, lists.visitStatuses, statuses, leadViews.neglected.days, role.id, leads])
  const viewRows = useMemo(() => (isLeads && view ? rows.filter(row => matchesLeadView(view, row, viewContext)) : rows), [isLeads, view, rows, viewContext])
  const keep = [cfg.titleKey, ...(cfg.statusKey ? [cfg.statusKey] : [])]
  const columns = useMemo(() => visibleColumns(allCols, rows, choices, keep), [allCols, rows, choices])
  const setColumn = (key: string, shown: boolean) => { const next = { ...choices, [key]: shown }; setChoices(next); saveChoices(email, cfg.id, next) }
  const list = useMemo(() => {
    const s = q.toLowerCase()
    let out = viewRows.filter(r => matchesCustomFilters(r, filterDefs, customFilter) && (!status || (cfg.id === 'leads' ? resolveStatus(r.status, statuses).id : r[cfg.statusKey!]) === status) && (!s || Object.values(r).some(v => String(v).toLowerCase().includes(s))))
    if (sort) {
      const column = cfg.cols.find(c => c.key === sort.k)
      const value = (row: Row) => (sort.k === 'score' ? scoreRank(row) : column?.charges && row.kind === 'charge' ? paymentName(row, column.charges) : column?.kind === 'chip' && column.list && !isBlank(row[sort.k]) ? labelOf(column.list, row[sort.k]) : row[sort.k])
      out = sortRows(out, sort, value, sort.k === 'budget' || column?.kind === 'money' || column?.kind === 'num')
    }
    if (!sort && phone && cfg.id === 'visits') {
      const today = istToday()
      const open = new Set(idsWhere(lists.visitStatuses, item => item.state === 'open'))
      const upcoming = (r: Row) => open.has(String(r.status)) && dayIst(r.when) >= today
      out = [...out.filter(upcoming).sort((a, b) => (a.when > b.when ? 1 : a.when < b.when ? -1 : 0)), ...out.filter(r => !upcoming(r)).sort((a, b) => (Date.parse(b.when) || 0) - (Date.parse(a.when) || 0))]
    }
    return out
  }, [viewRows, q, status, sort, cfg, statuses, phone, lists.visitStatuses, filterDefs, customFilter])
  // Table and phone cards share this; counts, totals, CSV and select all keep the full list.
  const paged = useVisibleRows(list)
  const filtering = q !== '' || status !== '' || view !== '' || Object.values(customFilter).some(Boolean)
  const emptyState = rows.length > 0 || filtering
    ? <EmptyState message={`No ${cfg.singular.toLowerCase()} matches these filters.`} action={{ label: 'Clear filters', onClick: () => { setQ(''); setStatus(''); setView(''); setCustomFilter({}) } }} />
    : <EmptyState message={`No ${cfg.singular.toLowerCase()} yet.`} action={editable ? { label: `New ${cfg.singular.toLowerCase()}`, onClick: () => setModal(true) } : undefined} />
  const Icon = NAV.find(n => n.id === cfg.id)!.icon
  const forcedValues: Row = role.ownOnly && ['leads', 'visits', 'deals'].includes(cfg.id) ? { exec: role.person } : {}
  const forced = Object.keys(forcedValues)
  const chosenIds = () => selectedRows(list, selected).map(row => String(row.id))
  const askBulk = (kind: BulkKind, detail: string, act: (ids: string[]) => unknown) => setBulk({ kind, detail, run: async () => {
    const ids = chosenIds()
    // false: nothing happened, so nothing is logged and the selection stays.
    if ((await act(ids)) === false) return
    const { event, detail: entry } = auditDetail(kind, ids.length)
    logAudit(event, entry)
    setSelected(new Set())
  } })
  const tagField = customDefs.find(def => def.entity === customEntity && def.id === 'tags' && def.type === 'multiselect' && def.active)
  const tagItems = tagField && ['leads', 'deals'].includes(cfg.id) ? (itemsOfList(lists, tagField.listId) as ConfigItem[]) : []
  const askTags = (mode: 'add' | 'remove', tag: ConfigItem) => {
    const chosen = selectedRows(list, selected)
    const add = mode === 'add' ? [tag.id] : []
    const remove = mode === 'remove' ? [tag.id] : []
    if (tagChanges(chosen, add, remove).length === 0) return notify('Nothing to change')
    const skipped = tagRowsSkipped(chosen, add, remove)
    const detail = `${mode === 'add' ? 'Add' : 'Remove'} tag "${tag.label}"${skipped ? ` (max ${MAX_TAGS} tags: skipped on ${skipped} record${skipped === 1 ? '' : 's'})` : ''}`
    // Audited by the rows actually changed; a failed write is still logged so a partial write can be traced.
    setBulk({ kind: 'tag', detail, run: async () => {
      const changes = tagChanges(selectedRows(list, new Set(chosenIds())), add, remove)
      if (changes.length === 0) { notify('Nothing to change'); setSelected(new Set()); return }
      try {
        await actions.patchEach?.(changes)
      } catch (error) {
        logAudit('bulk_update', `tag failed after attempting ${changes.length}`)
        throw error
      }
      logAudit(auditDetail('tag', changes.length).event, auditDetail('tag', changes.length).detail)
      setSelected(new Set())
    } })
  }
  const exportLeads = (ids: string[]) => {
    const chosen = rows.filter(row => ids.includes(String(row.id)))
    const csv = toCsv(leadColumns({ lists, statuses, fields: customDefs, role: role.id, maskPhones }), chosen as never[])
    return downloadPermitted('leads', csvFilename('leads'), csv, chosen.length).then(refusal => { if (refusal) notify(refusal); return !refusal })
  }
  const move = (id: string, stage: string) => { const deal = rows.find(r => r.id === id); if (deal) void changeDealStage(deal, stage) }
  return (
    <>
      <TopBar title={cfg.label} icon={<Icon size={16} />}>
        {!loading && <span className="count">{list.length}</span>}
        {cfg.id === 'deals' && <div className="seg"><button className={mode === 'board' ? 'on' : ''} onClick={() => setMode('board')}><LayoutGrid size={14} />Kanban</button><button className={mode === 'table' ? 'on' : ''} onClick={() => setMode('table')}><Table2 size={14} />Table</button></div>}
        <div className="search"><Search size={14} /><input placeholder="Search…" value={q} onChange={e => setQ(e.target.value)} /></div>
        <SavedViews page={cfg.id} current={{ q, status, view, custom: customFilter }} onApply={f => { setQ(f.q); setStatus(f.status); setView(f.view as LeadViewId | ''); setCustomFilter(f.custom) }} />
        {cfg.id === 'leads' && <label className="sel"><Filter size={14} /><StatusSelect value={status} allLabel="All statuses" onChange={setStatus} /></label>}
        {cfg.statusKey && cfg.id !== 'leads' && <label className="sel"><Filter size={14} /><select value={status} onChange={e => setStatus(e.target.value)}><option value="">All {cfg.statusKey === "stage" ? "stages" : "statuses"}</option>{cfg.statusOpts!.map(o => <option key={o} value={o}>{cfg.statusLabels?.[o] ?? o}</option>)}</select></label>}
        <label className="sel"><ArrowUpDown size={14} /><select value={sort ? sort.k + '|' + sort.d : ''} onChange={e => { const [k, d] = e.target.value.split('|'); setSort(k ? { k, d: Number(d) as 1 | -1 } : null) }}><option value="">Sort</option>{allCols.flatMap(c => [<option key={c.key + 1} value={c.key + '|1'}>{c.label} ↑</option>, <option key={c.key + 2} value={c.key + '|-1'}>{c.label} ↓</option>])}</select></label>
        {filterDefs.map(def => def.type === 'multiselect'
          ? <TagFilter key={def.id} label={def.label} items={itemsOfList(lists, def.listId) as ConfigItem[]} value={customFilter[def.id] ?? ''} onChange={value => setCustomFilter(current => ({ ...current, [def.id]: value }))} />
          : def.type === 'select'
          ? <label key={def.id} className="sel"><span>{def.label}</span><select value={customFilter[def.id] ?? ''} onChange={e => setCustomFilter(current => ({ ...current, [def.id]: e.target.value }))}><option value="">All</option>{itemsOfList(lists, def.listId).filter(item => item.active).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
          : <label key={def.id} className="sel"><span>{def.label}</span><input type="date" aria-label={def.label + ' from'} value={customFilter[def.id + ':from'] ?? ''} onChange={e => setCustomFilter(current => ({ ...current, [def.id + ':from']: e.target.value }))} /><input type="date" aria-label={def.label + ' to'} value={customFilter[def.id + ':to'] ?? ''} onChange={e => setCustomFilter(current => ({ ...current, [def.id + ':to']: e.target.value }))} /></label>)}
        {mode === 'table' && !phone && <div className="col-pick" ref={columnsPanel}>
          <button className="btn" aria-haspopup="menu" aria-expanded={pickColumns} onClick={() => setPickColumns(open => !open)}>Columns</button>
          {pickColumns && <div className="menu menu-down menu-cols" role="menu">{allCols.map(c => <label key={c.key} className="hr-check col-opt"><input type="checkbox" checked={columns.some(item => item.key === c.key)} disabled={keep.includes(c.key)} onChange={e => setColumn(c.key, e.target.checked)} />{c.label}</label>)}</div>}
        </div>}
        {editable && <button className="btn pri" disabled={loading} onClick={() => setModal(true)}><Plus size={14} />New</button>}
      </TopBar>
      {isLeads && <div className="views" role="group" aria-label="Saved views">
        {archivedRows.length > 0 || showArchived ? <button className={'btn' + (showArchived ? ' pri' : '')} aria-pressed={showArchived} onClick={() => { setShowArchived(!showArchived); setView(''); setSelected(new Set()) }}>Archived <span className="count">{archivedRows.length}</span></button> : null}
        {visibleLeadViews(leadViews, role.id === 'admin').map(item => <button key={item.id} className={'btn' + (view === item.id ? ' pri' : '')} aria-pressed={view === item.id} onClick={() => { setView(view === item.id ? '' : item.id); setSelected(new Set()) }}>{item.label} {!loading && <span className="count">{rows.filter(row => matchesLeadView(item.id, row, viewContext)).length}</span>}</button>)}
      </div>}
      {(isLeads || cfg.id === 'deals') && editable && selected.size > 0 && <div className="bulk" role="toolbar" aria-label="Bulk actions">
        <b>{selectedRows(list, selected).length} selected</b>
        {isLeads && canBulkAssign(role) && <select aria-label="Assign to" value="" onChange={e => { const person = staff.find(item => item.email === e.target.value); if (person) { reasonRef.current = ''; setReason(''); askBulk('assign', person.name, ids => actions.patchMany?.(ids, assignChanges(person, reasonRef.current))) } }}><option value="">Assign to…</option>{staff.map(person => <option key={person.email} value={person.email}>{person.name}</option>)}</select>}
        {isLeads && canBulkAssign(role) && <select aria-label="Pin score band" value="" onChange={e => { const pick = e.target.value; if (pick) askBulk('pin', pick === 'auto' ? 'the automatic band' : BAND_LABEL[pick as ScoreBand], ids => actions.patchMany?.(ids, pinChanges(pick === 'auto' ? '' : (pick as ScoreBand)))) }}><option value="">Pin score band…</option>{SCORE_BANDS.map(band => <option key={band} value={band}>{BAND_LABEL[band]}</option>)}<option value="auto">Automatic (remove pin)</option></select>}
        {isLeads && <select aria-label="Change status" value="" onChange={e => { const next = bulkStatusOptions(statuses).find(item => item.id === e.target.value); if (next) askBulk('status', next.label, ids => actions.patchMany?.(ids, { status: next.id })) }}><option value="">Change status…</option>{bulkStatusOptions(statuses).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>}
        {(['add', 'remove'] as const).filter(mode => mode === 'remove' ? tagItems.length > 0 : tagItems.some(item => item.active)).map(mode => <select key={mode} aria-label={mode === 'add' ? 'Add tag' : 'Remove tag'} value="" onChange={e => { const tag = tagItems.find(item => item.id === e.target.value); if (tag) askTags(mode, tag) }}><option value="">{mode === 'add' ? 'Add tag…' : 'Remove tag…'}</option>{tagItems.filter(item => mode === 'remove' || item.active).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>)}
        {isLeads && <button className="btn" onClick={() => askBulk('export', '', ids => exportLeads(ids))}>Export CSV</button>}
        <button className="btn" onClick={() => setSelected(new Set())}>Clear</button>
      </div>}
      {phone && cfg.id === 'deals' && mode === 'table' && <div className="stage-chips" role="group" aria-label="Deal stage">{lists.dealStages.filter(item => item.active || viewRows.some(row => row.stage === item.id)).map(item => { const inStage = viewRows.filter(row => row.stage === item.id); return <button type="button" key={item.id} className="chip stage-chip" aria-pressed={status === item.id} onClick={() => setStatus(status === item.id ? '' : item.id)}>{item.label} <b>{inStage.length}</b><small>{inrShort(inStage.reduce((sum, row) => sum + (Number(row.value) || 0), 0))}</small></button> })}</div>}
      {loading && rows.length === 0 ? (phone || (cfg.id === 'deals' && mode === 'board') ? <SkeletonCards /> : <SkeletonRows />) : cfg.id === 'deals' && mode === 'board' ? (
        <div className="board">
          {lists.dealStages.filter(item => item.active || list.some(r => r.stage === item.id)).map(({ id: st, label: stLabel, color: stColor }) => (
            <BoardColumn key={st} stage={st} label={stLabel} color={stColor} cards={list.filter(r => r.stage === st)} editable={editable} onMove={move} onOpen={setOpen} />
          ))}
        </div>
      ) : phone ? (
        <ul className="rc-list">
          {paged.visible.map(r => {
            const statusCol = cfg.cols.find(c => c.key === cfg.statusKey)
            const extras = (cfg.card ?? cfg.cols.filter(c => c.key !== cfg.titleKey && c.key !== cfg.statusKey).slice(0, 3)).filter(c => r[c.key] !== undefined && r[c.key] !== '')
            return (
              <li key={r.id} className="rc" tabIndex={0} onClick={() => openCard(r)} onKeyDown={onEnter(() => openCard(r))}>
                <div className="rc-h"><b><NameText value={r[cfg.titleKey]} /></b>{isLeads && <GreBadge row={r} />}{statusCol && r[statusCol.key] !== undefined && r[statusCol.key] !== '' && cell(statusCol, r)}</div>
                {extras.filter(c => c.kind === 'phone').map(c => <div key={c.key} className="rc-p">{cell(c, r)}</div>)}
                <div className="rc-m">{extras.filter(c => c.kind !== 'phone').map(c => c.kind === 'chip' ? <span key={c.key}>{cell(c, r)}</span> : c.key === 'followUpDate' && dayIst(r[c.key]) !== '' && dayIst(r[c.key]) < istToday() ? <span key={c.key} className="rc-over">{c.label} {show(c, r)} · Overdue</span> : <span key={c.key}>{c.key === 'exec' || cfg.id === 'visits' ? '' : c.label + ' '}{cfg.id === 'visits' && c.key === 'when' && whenLabel(r.when) ? whenLabel(r.when) : show(c, r)}</span>)}</div>
              </li>
            )
          })}
          <li><LoadMore {...paged} /></li>
          {!list.length && emptyState}
        </ul>
      ) : (
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th className="chk"><input type="checkbox" aria-label="Select all" checked={list.length > 0 && list.every(r => selected.has(r.id))} onChange={() => setSelected(toggleAll(selected, list.map(r => r.id)))} /></th>{columns.map(c => <th key={c.key} style={minWidthStyle(c.w)} tabIndex={0} aria-sort={sort?.k === c.key ? (sort.d === 1 ? 'ascending' : 'descending') : undefined} onClick={() => toggleSort(c.key)} onKeyDown={onEnter(() => toggleSort(c.key))}>{c.label}{sort?.k === c.key && (sort.d === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}</th>)}</tr></thead>
            <tbody>{paged.visible.map(r => <tr key={r.id} tabIndex={0} onClick={() => setOpen(r)} onKeyDown={onEnter(() => setOpen(r))} className={open?.id === r.id ? 'sel-row' : ''}><td className="chk" onClick={e => e.stopPropagation()}><input type="checkbox" aria-label={`Select ${r[cfg.titleKey]}`} checked={selected.has(r.id)} onChange={() => setSelected(toggleId(selected, r.id))} /></td>{columns.map(c => <td key={c.key}>{isLeads && editable && c.kind === 'status' ? <span onClick={e => e.stopPropagation()}><StatusSelect value={r.status} onChange={id => void changeLeadStatus(r, id)} handOnly /></span> : <>{cell(c, r)}{isLeads && c.key === cfg.titleKey && <GreBadge row={r} />}</>}</td>)}</tr>)}</tbody>
          </table>
          <LoadMore {...paged} />
          {!list.length && emptyState}
        </div>
      )}
      {open && isRecordModule(cfg.id) && <RecordDrawer key={open.id} record={rows.find(r => r.id === open.id) ?? open} config={RECORD_CONFIGS[cfg.id]} manage={editable} canAssign={seesAllRecords(role, cfg.id) && editable} staff={staff} fields={cfg.cols.map(c => <div className="fr" key={c.key}><label>{c.label}</label><div>{c.kind === 'phone' && open[c.key] ? <PhoneText value={(rows.find(r => r.id === open.id) ?? open)[c.key]} revealFor={`${cfg.id} ${open.id}`} /> : cell(c, rows.find(r => r.id === open.id) ?? open)}</div></div>)} onDelete={cfg.id === 'leads' ? (role.id === 'admin' ? () => setRemoval({ title: 'Archive this lead?', body: 'It will be hidden from lists but kept in the database; admin can restore it any time.', label: 'Archive lead', run: () => { void actions.patch(open.id, { archived: 1, archivedAt: new Date().toISOString(), archivedBy: email }); logAudit('record_archived', `lead ${open.id} ${open.name}`); setOpen(null) } }) : undefined) : () => setRemoval({ title: `Delete ${cfg.singular.toLowerCase()}?`, body: `"${open[cfg.titleKey]}" will be deleted. This cannot be undone.`, label: `Delete ${cfg.singular.toLowerCase()}`, run: () => { actions.remove(open.id); setOpen(null) } })} onClose={() => setOpen(null)} />}
      {open && !isRecordModule(cfg.id) && <Drawer key={open.id} bookings={bookings} notify={notify} cfg={cfg} staff={staff} row={rows.find(r => r.id === open.id) ?? open} manage={isRecordId(cfg.id) && editable} canAssign={seesAllRecords(role, cfg.id as PageId) && cfg.fields.some(f => f.key === 'exec')} actions={actions} onClose={() => setOpen(null)} />}
      {bulk && <Dialog title="Confirm" onClose={() => setBulk(null)} busy={bulkSave.busy} dirty={false}
        footer={requestClose => <><Button disabled={bulkSave.busy} onClick={requestClose}>Cancel</Button><Button variant="primary" busy={bulkSave.busy} disabled={bulk.kind === 'assign' && reasonError(assignment, reason) !== ''} onClick={() => { void bulkSave.submit(bulk.run).then(ok => { if (ok) setBulk(null) }) }}>{bulkSave.error ? 'Retry' : 'Confirm'}</Button></>}>
        <p>{confirmText(bulk.kind, chosenIds().length, bulk.detail, cfg.id === 'deals' ? 'deal' : 'lead')}</p>{bulk.kind === 'assign' && <label className="cset-field"><span>Reason{assignment.requireReason ? ' (required)' : ''}</span><textarea aria-label="Reassignment reason" maxLength={300} value={reason} onChange={e => { reasonRef.current = e.target.value; setReason(e.target.value) }} /></label>}{bulkSave.error && <em className="err">{bulkSave.error}</em>}
      </Dialog>}
      {removal && <ConfirmDialog title={removal.title} body={removal.body} confirmLabel={removal.label} destructive onConfirm={() => { removal.run(); setRemoval(null) }} onCancel={() => setRemoval(null)} />}
      {/* Waits for the rows: the form checks duplicate phone and email against them. */}
      {modal && editable && !loading && <NewModal cfg={cfg} hidden={forced} existing={rows} leads={leads} archivedLeads={archivedLeads} onClose={closeModal} onSave={row => { actions.add({ ...row, ...forcedValues, id: newId(cfg.prefix) }); closeModal() }} />}
    </>
  )
}

export function Drawer({ bookings, notify, cfg, staff, row, manage, canAssign, actions, onClose }: { bookings: { loading: boolean; failed: boolean }; notify: (message: string, action?: ToastAction) => void; cfg: Cfg; staff: Staff[]; row: Row; manage: boolean; canAssign: boolean; actions: RowActions; onClose: () => void }) {
  const { lists, forms } = useCrmSettings()
  const masked = usePhoneMasked()
  const panel = useRef<HTMLDivElement>(null)
  const dismiss = useDismiss(panel, onClose, { ignore: ROW_SELECTOR })
  // Why a payment row has no payment button yet.
  const bookingCheck = bookings.failed ? 'Could not check this booking. Reload to try again.' : bookings.loading ? 'Checking this booking' : ''
  // The drawer follows the same form rules as the New form; modules without form settings (inventory) are left alone.
  const formModule = (FORM_MODULES as readonly string[]).includes(cfg.id) ? (cfg.id as FormModule) : null
  const shown = (key: string) => !formModule || isFieldVisible(forms, formModule, key)
  const named = (key: string, fallback: string) => (formModule ? fieldLabel(forms, formModule, key, fallback) : fallback)
  const mustFill = (key: string) => formModule !== null && isFieldRequired(forms, formModule, key, false)
  
  const patch = (changes: Row) => actions.patch(row.id, changes)
  // Payments are never marked paid silently: both routes open the same form, which ends in a review.
  const [paying, setPaying] = useState(false)
  const [amountChange, setAmountChange] = useState<number | null>(null)
  // Receipts are issued by the server (recordReceipt); it updates the milestone rows, so the app never writes paid, status, paidOn, mode or reference.
  const onRecorded = (input: PaymentInput, receiptNumber: string) => {
    setPaying(false)
    notify(`Recorded ${inrExact(input.amount)} for ${maskName(masked, row.customer)}${receiptNumber ? ` (receipt ${receiptNumber})` : ''}`)
  }
  const changeStatus = (status: string) => { if (cfg.id !== 'payments') patch({ [cfg.statusKey!]: status }) }
  const [deleting, setDeleting] = useState(false)
  const remove = () => setDeleting(true)
  const extras: ReactNode = cfg.id === 'visits' ? <>
    <CommitInput key={'w' + row.when} label={named('when', 'Date & time')} type={/^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?(Z|\+00:00)?)?$/.test(String(row.when)) ? 'date' : 'datetime-local'} value={/^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?(Z|\+00:00)?)?$/.test(String(row.when)) ? toInputDate(row.when) : toInputDateTime(row.when)} onCommit={value => { const iso = fromInput(value); if (iso) patch({ when: iso, ...(row.status === 'Scheduled' ? { status: 'Rescheduled' } : {}) }) }} />
    {shown('feedback') && <CommitInput key={'f' + row.feedback} label={named('feedback', 'Feedback')} maxLength={120} value={row.feedback === '—' ? '' : String(row.feedback ?? '')} onCommit={value => { if (!value.trim() && mustFill('feedback')) return; patch({ feedback: value.trim() }) }} />}
  </> : cfg.id === 'payments' ? <>
    {!isClosed(row) && row.status !== LAPSED_STATUS && (bookingCheck ? <p className="muted" role="status">{bookingCheck}</p>
      : <button className="btn pri" onClick={() => setPaying(true)}><Wallet size={14} />Record payment</button>)}
    <CommitInput key={'d' + row.due} label={named('due', 'Due date')} type="date" value={toInputDate(row.due)} onCommit={value => { const iso = fromInput(value); if (iso) patch({ due: iso }) }} />
    <CommitInput key={'a' + row.amount} label={named('amount', 'Amount (₹)')} type="number" value={String(row.amount)} onCommit={value => { const amount = Number(value); if (amount > 0 && amount !== row.amount) { if (row.status === 'Paid' || amount <= Number(row.paid)) setAmountChange(amount); else patch({ amount }) } }} />
  </> : null
  return (
    <div className="drawer" ref={panel}>
      <div className="dr-h"><span className="av lg">{initials(maskName(masked, row[cfg.titleKey]).replace(/[^A-Za-z0-9 ]/g, '') || 'S')}</span><div><div className="dr-t">{maskName(masked, row[cfg.titleKey])}</div><small>{cfg.singular} · {row.id}</small></div><button className="ico" aria-label="Close" onClick={dismiss}><X size={16} /></button></div>
      <div className="dr-b">
        {manage && <>
          <div className="sec">Manage</div>
          <label className="in"><span>{cfg.statusKey === 'stage' ? 'Stage' : 'Status'}</span><select value={row[cfg.statusKey!]} disabled={cfg.id === 'payments'} onChange={e => changeStatus(e.target.value)}>{(cfg.statusOpts!.includes(row[cfg.statusKey!]) ? cfg.statusOpts! : [row[cfg.statusKey!], ...cfg.statusOpts!]).map(o => <option key={o} value={o}>{cfg.statusLabels?.[o] ?? o}</option>)}</select></label>
          {extras}
          {deleting && <ConfirmDialog title={`Delete ${cfg.singular.toLowerCase()}?`} body={`"${maskName(masked, row[cfg.titleKey])}" will be deleted. This cannot be undone.`} confirmLabel={`Delete ${cfg.singular.toLowerCase()}`} destructive onConfirm={() => { actions.remove(row.id); onClose() }} onCancel={() => setDeleting(false)} />}
          {paying && <RecordPaymentDialog row={row} modes={lists.paymentModes} onRecorded={onRecorded} onClose={() => setPaying(false)} />}
          {amountChange !== null && <ConfirmDialog title="Change the amount of a paid milestone?" body={`Amount changes from ${inrExact(Number(row.amount))} to ${inrExact(amountChange)}. The ${inrExact(Number(row.paid) || 0)} already received stays as recorded${amountChange > Number(row.paid) ? ' and the difference becomes due again' : amountChange < Number(row.paid) ? ', which is more than the new amount' : ''}.`} confirmLabel={`Change to ${inrExact(amountChange)}`} destructive onConfirm={() => { patch({ amount: amountChange }); setAmountChange(null) }} onCancel={() => setAmountChange(null)} />}
          {canAssign && <label className="in"><span>Assigned to</span><select value={assigneeValue(row, staff)} onChange={e => patch(assigneePatch(staff, e.target.value))}><AssigneeOptions record={row} staff={staff} /></select></label>}
          <button className="btn" onClick={remove}><Trash2 size={14} />Delete {cfg.singular.toLowerCase()}</button>
        </>}
        <div className="sec">Fields</div>
        {cfg.cols.map(c => <div className="fr" key={c.key}><label>{c.label}</label><div>{cell(c, row)}</div></div>)}
      </div>
    </div>
  )
}

// Required-ness of the built-in checks follows the admin's form settings (a hidden field is never required); fields the admin made required
// that the checks above do not cover are checked last.
// One message per invalid field (keyed by field key), so each shows under its own input.
function validate(cfg: Cfg, v: Row, forms: FormSettings, phoneLength = 10): Record<string, string> {
  const filled = (key: string) => String(v[key] ?? '').trim() !== ''
  const module = cfg.id as FormModule
  const errors: Record<string, string> = {}
  const bad = (key: string, message: string) => { if (!errors[key]) errors[key] = message }
  const need = (key: string, builtIn: boolean, message: string) => { if (isFieldRequired(forms, module, key, builtIn) && !filled(key)) bad(key, message) }
  if (cfg.id === 'leads') {
    need('name', true, 'Name is required')
    if (!filled('phone') && !filled('email')) bad('phone', 'Enter a phone number or an email')
    if (filled('phone') && phoneProblem(String(v.phone).trim(), phoneLength)) bad('phone', phoneProblem(String(v.phone).trim(), phoneLength))
    if (filled('email') && !validEmail(String(v.email).trim())) bad('email', 'Enter a valid email address')
    need('config', false, 'Config is required')
    need('exec', true, 'Assigned to is required')
  }
  if (cfg.id === 'deals') {
    need('unit', true, 'Unit is required')
    need('customer', true, 'Customer is required')
    if (!(Number(v.value) > 0)) bad('value', 'Value is required')
    if (filled('phone') && !validPhone(String(v.phone).trim())) bad('phone', 'Enter a valid phone number (8 to 16 digits)')
    if (filled('email') && !validEmail(String(v.email).trim())) bad('email', 'Enter a valid email address')
  }
  if (cfg.id === 'visits') {
    if (!String(v.leadId ?? '').trim()) bad('lead', 'Lead is required')
    need('project', true, 'Project is required')
    if (!fromInput(String(v.when ?? ''))) bad('when', 'Date and time are required')
  }
  if (cfg.id === 'payments') {
    need('booking', true, 'Booking is required')
    need('customer', true, 'Customer is required')
    need('milestone', true, 'Milestone is required')
    if (!fromInput(String(v.due ?? ''))) bad('due', 'Due date is required')
    if (!(Number(v.amount) > 0)) bad('amount', 'Amount is required')
  }
  for (const f of cfg.fields) if (f.key !== 'status' && f.type !== 'leadStatus' && f.type !== 'select' && isFieldRequired(forms, module, f.key, false) && (f.type === 'number' ? !(Number(v[f.key]) > 0) : !filled(f.key))) bad(f.key, `${fieldLabel(forms, module, f.key, f.label)} is required`)
  return errors
}

const INPUT_TYPES = { number: 'number', date: 'date', datetime: 'datetime-local', text: 'text' }

// Visits must point at a real lead: type to search by name or phone, then pick one.
function LeadPicker({ leads, archivedLeads = [], value, pickedId, onSearch, onPick, describedBy, required, onBlur }: { describedBy?: string; required?: boolean; onBlur?: () => void; leads: Row[]; archivedLeads?: Row[]; value: string; pickedId: string; onSearch: (text: string) => void; onPick: (lead: Row) => void }) {
  const { lists } = useCrmSettings()
  const masked = usePhoneMasked()
  const shownPhone = (phone: unknown) => String(masked ? maskPhone(phone) : phone ?? '')
  const found = leads.find(lead => lead.id === pickedId)
  const picked = found && masked && found.phone ? { ...found, phone: maskPhone(found.phone) } : found
  const needle = value.trim().toLowerCase()
  const { matches, onlyArchived } = picked ? { matches: [] as Row[], onlyArchived: false } : searchLeads(leads, archivedLeads, value)
  return <>
    <input aria-label="Search lead" aria-describedby={describedBy} aria-invalid={describedBy ? true : undefined} aria-required={required || undefined} onBlur={onBlur} placeholder="Search lead by name or phone" autoComplete="off" value={picked ? maskName(masked, value) : value} onChange={e => onSearch(e.target.value)} />
    {matches.length > 0 && <ul className="lead-pick" role="listbox">{matches.map(lead => <li key={lead.id}><button type="button" role="option" aria-selected={false} onClick={() => onPick(lead)}>{maskName(masked, lead.name)} · {shownPhone(lead.phone) || 'no phone'}</button></li>)}</ul>}
    {!picked && needle !== '' && matches.length === 0 && <em className="muted" role="status">{onlyArchived ? ARCHIVED_ONLY_MESSAGE : 'No matching lead'}</em>}
    {picked && <small className="muted">Phone {String(picked.phone || '–')}{picked.source ? ` · Source ${labelOf(lists.sources, picked.source)}` : ''}</small>}
  </>
}

function NewModal({ cfg, hidden, existing = [], leads = [], archivedLeads = [], onClose, onSave }: { cfg: Cfg; hidden: string[]; existing?: Row[]; leads?: Row[]; archivedLeads?: Row[]; onClose: () => void; onSave: (r: Row) => void }) {
  const { lists, forms, validation, fields: customDefs } = useCrmSettings()
  const [custom, setCustom] = useState<CustomValues>({})
  const [customErrors, setCustomErrors] = useState<Record<string, string>>({})
  const customEntity = cfg.id === 'inventory' ? 'units' : cfg.id
  const fields = cfg.fields.filter(f => !hidden.includes(f.key) && isFieldVisible(forms, cfg.id as FormModule, f.key))
  const { statuses, role: customRole } = useCrm()
  const [v, setV] = useState<Row>(() => Object.fromEntries(cfg.fields.map(f => [f.key, f.type === 'leadStatus' ? statuses[0]?.id ?? DEFAULT_STATUS_ID : f.type === 'select' ? (f.optional ? '' : f.options![0] ?? '') : f.type === 'number' ? 0 : ''])))
  const [error, setError] = useState('')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  // Required fields are the ones the form's own rules flag as 'is required' on an empty form.
  const requiredKeys = new Set(Object.entries(validate(cfg, Object.fromEntries(cfg.fields.map(f => [f.key, f.type === 'number' ? 0 : ''])), forms, validation.phoneLength)).filter(([, message]) => message.endsWith('required')).map(([key]) => key))
  const control = (key: string) => ({ 'aria-required': requiredKeys.has(key) || undefined, 'aria-invalid': errors[key] ? true : undefined, 'aria-describedby': errors[key] ? `err-${key}` : undefined, onBlur: () => setErrors(current => ({ ...current, [key]: validate(cfg, v, forms, validation.phoneLength)[key] ?? '' })) })
  const execOptions = cfg.fields.find(field => field.key === 'exec')?.options ?? []
  const pickLead = (lead: Row) => {
    const owner = leadOwnerOption(lead, execOptions, cfg.fields.find(field => field.key === "exec")?.labels)
    setV({ ...v, leadId: lead.id, lead: lead.name, ...(owner ? { exec: owner } : {}) })
  }
  const save = () => {
    if (saving) return
    const problems = validate(cfg, v, forms, validation.phoneLength)
    setErrors(problems)
    const firstBad = fields.find(f => problems[f.key])
    if (firstBad) { setError(''); return void document.querySelector<HTMLElement>(`[data-field="${firstBad.key}"] :is(input,select,textarea)`)?.focus() }
    const checked = checkCustom(customDefs, customEntity, customRole.id, lists, custom, false)
    setCustomErrors(checked.errors)
    if (!checked.ok) return setError('Fix the highlighted fields')
    const customPart = Object.keys(checked.values).length ? { custom: checked.values } : {}
    setSaving(true)
    if (isRecordId(cfg.id)) {
      const clean = Object.fromEntries(cfg.fields.map(f => [f.key, f.type === 'date' || f.type === 'datetime' ? fromInput(String(v[f.key])) : typeof v[f.key] === 'string' ? v[f.key].trim() : v[f.key]]))
      // The assignee is picked by email; the record keeps the name and the email.
      const execLabels = cfg.fields.find(f => f.key === 'exec')?.labels
      if (execLabels?.[String(clean.exec)]) Object.assign(clean, { exec: execLabels[String(clean.exec)], execEmail: String(clean.exec) })
      const extra: Row = cfg.id === 'deals' ? { unitId: '' } : cfg.id === 'payments' ? { paid: 0, mode: activeItems(lists.paymentModes)[0]?.id ?? D.PAYMENT_MODES[0], status: new Date(clean.due) < new Date() ? 'Overdue' : 'Due' } : cfg.id === 'visits' ? { leadId: String(v.leadId) } : {}
      return onSave({ ...clean, ...extra, ...customPart, created: new Date().toISOString() })
    }
    const row: Row = { ...v, created: new Date().toISOString(), when: new Date().toISOString(), due: new Date().toISOString(), paid: 0, leads: 0, bookings: 0, sba: v.sba ?? 0 }
    onSave({ ...row, ...customPart })
  }
  return (
    <Dialog title={`New ${cfg.singular}`} onClose={onClose} busy={saving} bodyClass=""
      footer={requestClose => <><Button disabled={saving} onClick={requestClose}>Cancel</Button><Button variant="primary" busy={saving} onClick={save}>Create</Button></>}>
{fields.map(f => (
          <label key={f.key} className="in" data-field={f.key}><span>{fieldLabel(forms, cfg.id as FormModule, f.key, f.label)}{requiredKeys.has(f.key) && <> <i className="req">required</i></>}</span>
            {f.type === 'lead' ? <LeadPicker leads={leads} archivedLeads={archivedLeads} value={String(v.lead ?? '')} pickedId={String(v.leadId ?? '')} onSearch={text => setV({ ...v, lead: text, leadId: '' })} onPick={lead => pickLead(lead)} describedBy={errors.lead ? 'err-lead' : undefined} required={requiredKeys.has('lead')} onBlur={() => setErrors(current => ({ ...current, lead: validate(cfg, v, forms, validation.phoneLength).lead ?? '' }))} /> : f.type === 'leadStatus' ? <StatusSelect value={v[f.key]} onChange={value => setV({ ...v, [f.key]: value })} /> : f.type === 'select' ? <select {...control(f.key)} value={v[f.key]} onChange={e => setV({ ...v, [f.key]: e.target.value })}>{f.optional && <option value="">— Select —</option>}{f.options!.map(o => <option key={o} value={o}>{f.labels?.[o] ?? o}</option>)}</select>
              : <input {...control(f.key)} type={f.key === 'phone' ? 'tel' : f.key === 'email' ? 'email' : INPUT_TYPES[f.type ?? 'text']} enterKeyHint="next" autoCapitalize={f.key === 'email' ? 'off' : (f.key === 'name' || f.key === 'customer' || f.key === 'lead') ? 'words' : undefined} autoCorrect={f.key === 'email' ? 'off' : undefined} maxLength={f.key === 'phone' && cfg.id === 'leads' ? validation.phoneLength : f.type === 'text' || !f.type ? 120 : undefined} inputMode={f.key === 'phone' ? 'tel' : undefined} min={f.type === 'number' ? 0 : undefined} value={v[f.key]} onChange={e => setV({ ...v, [f.key]: f.type === 'number' ? Number(e.target.value) : f.key === 'phone' && cfg.id === 'leads' ? digitsOnly(e.target.value, validation.phoneLength) : e.target.value })} />}
            {f.key === 'phone' && cfg.id === 'leads' && String(v.phone) !== '' && (phoneProblem(String(v.phone), validation.phoneLength) ? <em className="err" id={`err-${f.key}`}>{phoneProblem(String(v.phone), validation.phoneLength)}</em> : findDuplicatePhone(String(v.phone), existing) && <em className="muted">Another lead ({findDuplicatePhone(String(v.phone), existing)?.name}) has this number</em>)}
            {errors[f.key] && !(f.key === 'phone' && cfg.id === 'leads' && phoneProblem(String(v.phone), validation.phoneLength)) && <em className="err" id={`err-${f.key}`}>{errors[f.key]}</em>}
            {f.key === 'email' && cfg.id === 'leads' && findDuplicateEmail(String(v.email), existing) && <em className="muted">Another lead ({findDuplicateEmail(String(v.email), existing)?.name}) has this email</em>}
          </label>))}<CustomFieldInputs entity={customEntity} values={custom} errors={customErrors} onChange={(id, value) => setCustom(current => ({ ...current, [id]: value }))} />{error && <p className="login-err" role="alert">{error}</p>}
    </Dialog>
  )
}

function Dashboard({ store, mine, showTeam, notify }: { store: Record<string, Row[]>; mine: Record<'leads' | 'visits' | 'tasks', Row[]>; showTeam: boolean; notify: (message: string) => void }) {
  const { lists, dashboard } = useCrmSettings()
  const { statuses } = useCrm()
  const live = computeKpis(store, lists, dashboard, undefined, undefined, lead => resolveStatus(lead.status, statuses).status?.isFinal === true)
  const summary = useDashboardSummary()
  const { bookings, monthKeys } = live
  const kpis = summary?.kpis ?? live.kpis
  const stageCounts = summary?.stageCounts ?? live.stageCounts
  const months = monthKeys.map(k => new Date(k + '-01T00:00').toLocaleString('en', { month: 'short' }))
  const mv = monthKeys.map(k => bookings.filter(d => String(d.created).startsWith(k)).length)
  const mx = Math.max(1, ...mv)
  const smax = Math.max(1, ...stageCounts.map(x => x.count))
  return (
    <>
      <TopBar title="Dashboard" icon={<LayoutDashboard size={16} />}>{summary && <span className="muted">{updatedLabel(summary)}</span>}</TopBar>
      <div className="pad">
        <NoticesCard notify={notify} />
        {showTeam && <TeamCard store={store} />}
        <MyTiles store={mine} />
        <div className="kpis stat-grid">{kpis.map(k => <StatTile key={k.id} label={k.label} value={k.value} note={k.note} />)}</div>
        <DashboardReports leads={store.leads} />
        <div className="grid2">
          <div className="panel"><h3>Bookings by month</h3>
            <svg viewBox="0 0 360 170" className="chart">{mv.map((v, i) => { const h = v / mx * 120; return <g key={i}><rect className={i === mv.length - 1 ? 'chart-bar chart-bar-now' : 'chart-bar'} x={20 + i * 56} y={140 - h} width={34} height={h} rx={4} /><text className="chart-val" x={37 + i * 56} y={134 - h} textAnchor="middle" fontSize="11">{v}</text><text className="chart-mon" x={37 + i * 56} y={158} textAnchor="middle" fontSize="11">{months[i]}</text></g> })}</svg></div>
          <div className="panel"><h3>Pipeline funnel</h3>{stageCounts.map(x => <div className="fun" key={x.id}><span>{x.label}</span><div><i style={widthStyle(x.count / smax * 100 + '%')} /></div><b>{x.count}</b></div>)}</div>
        </div>
      </div>
    </>
  )
}

function Team({ store, names }: { store: Record<string, Row[]>; names: string[] }) {
  return (<>
    <TopBar title="Sales Team" icon={<UserCog size={16} />} />
    <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Executive</th><th>Leads</th><th>Site visits</th></tr></thead>
      <tbody>{names.map(name => <tr key={name}><td><span className="av sm">{initials(name)}</span> {name}</td><td className="num">{store.leads.filter(l => l.exec === name).length}</td><td className="num">{store.visits.filter(v => v.exec === name).length}</td></tr>)}</tbody></table></div>
  </>)
}

type SettingsProps = { directory: Directory; appearance: AppearanceDoc; onAppearanceChange: (changes: Partial<AppearanceDoc>) => void; mode: ColorMode; onModeChange: (mode: ColorMode) => void }

function ActivityTab() {
  const { summary, reload } = useSignInSummary()
  return <div className="pad narrow"><SignInActivity summary={summary} reloadSummary={reload} /></div>
}

function Settings({ directory, appearance, onAppearanceChange, mode, onModeChange }: SettingsProps) {
  return (<>
    <div className="pad narrow">
      <AppearanceSettings appearance={appearance} onChange={onAppearanceChange} mode={mode} onModeChange={onModeChange} />
      <WorkspaceSettings appearance={appearance} onChange={onAppearanceChange} />
      <div className="panel"><h3>Members</h3>{directory.users.map(m => <div className="mem" key={m.email}><span className="av">{initials(m.name)}</span><div><b>{m.name}</b><small>{m.email}</small></div><Chip v={directory.roles.find(r => r.id === m.roleId)?.label ?? m.roleId} /></div>)}</div>
    </div>
  </>)
}
