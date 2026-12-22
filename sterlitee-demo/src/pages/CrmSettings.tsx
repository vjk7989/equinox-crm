import { useEffect, useRef, useState, type ComponentType } from 'react'
import { ConfirmDialog } from '../ui/Dialog'
import { groupSections } from './crmSettings/navGroups'
import { CostSheetSection } from './crmSettings/CostSheetSection'
import { GoogleAdsSection } from './crmSettings/GoogleAdsSection'
import { WebsiteSection } from './crmSettings/WebsiteSection'
import { MetaSection } from './crmSettings/MetaSection'
import { TelephonySection } from './crmSettings/TelephonySection'
import { WhatsAppSection } from './crmSettings/WhatsAppSection'
import { WhatsAppBotSection } from './crmSettings/WhatsAppBotSection'
import { MailSection } from './crmSettings/MailSection'
import { MetaManageSection } from './crmSettings/MetaManageSection'
import { PermissionsSection } from './crmSettings/PermissionsSection'
import { DashboardSection } from './crmSettings/DashboardSection'
import { FormsSection } from './crmSettings/FormsSection'
import { CollectionsSection, DealsSection, InventorySection, LeadOptionsSection } from './crmSettings/ListSections'
import { QuickChoicesSection } from './crmSettings/QuickChoicesSection'
import { CustomListsSection } from './crmSettings/CustomListsSection'
import { AssignmentSection } from './crmSettings/AssignmentSection'
import { ScoringSection } from './crmSettings/ScoringSection'
import { SchedulingSection } from './crmSettings/SchedulingSection'
import { QuestionnaireSection } from './crmSettings/QuestionnaireSection'
import { SystemSection } from './crmSettings/SystemSection'
import { SecuritySection } from './crmSettings/SecuritySection'
import { PartnersSection } from './crmSettings/PartnersSection'
import { MarketingSection } from './crmSettings/MarketingSection'
import { approvalSections } from './crmSettings/approvalSections'
import { bookingSections } from './crmSettings/bookingSections'
import { TasksSection } from './crmSettings/TasksSection'
import { CommandSection } from './crmSettings/CommandSection'
import { ReportsSection } from './crmSettings/ReportsSection'
import { financeSections } from './crmSettings/financeSections'
import { greSections } from './crmSettings/greSections'
import { inventorySections } from './crmSettings/inventorySections'
import { villaTypeSections } from './crmSettings/villaTypeSections'
import { TagsSection } from './crmSettings/TagsSection'
import { sectionHost, type SectionProps } from './crmSettings/section'
import { registerLeaveGuard } from '../leaveGuard'
import '../styles/crm-settings.css'

export type CrmSection = { id: string; title: string; component: ComponentType<SectionProps> }

// Order is the order on the page.
export const SECTIONS: CrmSection[] = [
  { id: 'lead-options', title: 'Lead options', component: LeadOptionsSection },
  { id: 'quick-choices', title: 'Call choices', component: QuickChoicesSection },
  { id: 'deals', title: 'Deals', component: DealsSection },
  { id: 'inventory', title: 'Inventory', component: InventorySection },
  { id: 'tags', title: 'Tags', component: TagsSection },
  { id: 'custom-lists', title: 'Custom lists', component: CustomListsSection },
  { id: 'scheduling', title: 'Site visits & tasks', component: SchedulingSection },
  { id: 'tasks', title: 'Task settings', component: TasksSection },
  { id: 'scoring', title: 'Scoring', component: ScoringSection },
  { id: 'assignment', title: 'Assignment & escalation', component: AssignmentSection },
  { id: 'collections', title: 'Collections', component: CollectionsSection },
  { id: 'google-ads', title: 'Google Ads', component: GoogleAdsSection },
  { id: 'website', title: 'Website', component: WebsiteSection },
  { id: 'meta', title: 'Meta lead ads', component: MetaSection },
  { id: 'meta-manage', title: 'Meta management', component: MetaManageSection },
  { id: 'telephony', title: 'Telephony', component: TelephonySection },
  { id: 'whatsapp', title: 'WhatsApp', component: WhatsAppSection },
  { id: 'whatsapp-bot', title: 'WhatsApp bot', component: WhatsAppBotSection },
  { id: 'email', title: 'Email', component: MailSection },
  { id: 'permissions', title: 'Permissions', component: PermissionsSection },
  { id: 'security', title: 'Security', component: SecuritySection },
  { id: 'partners', title: 'Partners', component: PartnersSection },
  { id: 'marketing', title: 'Marketing', component: MarketingSection },
  { id: 'forms', title: 'Fields & forms', component: FormsSection },
  { id: 'dashboard', title: 'Dashboard', component: DashboardSection },
  { id: 'cost-sheet', title: 'Cost sheet', component: CostSheetSection },
  { id: 'questionnaire', title: 'Questionnaire', component: QuestionnaireSection },
  { id: 'command', title: 'Command centre', component: CommandSection },
  { id: 'reports', title: 'Scheduled reports', component: ReportsSection },
  { id: 'system', title: 'System', component: SystemSection },
  ...inventorySections,
  ...villaTypeSections,
  ...approvalSections,
  ...bookingSections,
  ...greSections,
  ...financeSections,
]

export const isSectionId = (value: string) => SECTIONS.some(section => section.id === value)

type CrmSettingsPageProps = SectionProps & { section: string; onSection: (id: string) => void }

// Admin-only page. Each section keeps its own draft and saves only its own part of the document.
export function CrmSettingsPage({ section, onSection, ...props }: CrmSettingsPageProps) {
  const active = SECTIONS.find(item => item.id === section) ?? SECTIONS[0]
  const Active = active.component
  const [query, setQuery] = useState('')
  const [dirty, setDirty] = useState(false)
  const [undone, setUndone] = useState(0)
  const [leaving, setLeaving] = useState<string | null>(null)
  const [resetting, setResetting] = useState<(() => void) | null>(null)
  const host = useRef({ setDirty: (value: boolean) => { dirtyRef.current = value; setDirty(value) }, undo: () => setUndone(count => count + 1), askReset: (run: () => void) => setResetting(() => run) }).current
  sectionHost.current = host
  const dirtyRef = useRef(false) // read by the leave guard; declared after the host ref on purpose (tests index hooks by order)
  const [leavingPage, setLeavingPage] = useState<(() => void) | null>(null)
  useEffect(() => () => { sectionHost.current = null }, [])
  const go = (id: string) => { if (id === active.id) return; if (dirty) setLeaving(id); else onSection(id) }
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])
  // Browser Back, the top tabs and the side menu change the hash; the router asks here before accepting it.
  useEffect(() => registerLeaveGuard(proceed => { if (!dirtyRef.current) return true; setLeavingPage(() => proceed); return false }), [])
  const groups = groupSections(SECTIONS, query)
  return (
    <div className="pad"><div className="cset">
      <nav className="cset-nav" aria-label="Settings sections">
        <input className="cset-find" type="search" aria-label="Find a setting" placeholder="Find a setting" value={query} onChange={event => setQuery(event.target.value)} />
        {groups.map(group => (
          <div key={group.heading} className="cset-group">
            <h3>{group.heading}</h3>
            {group.items.map(item => <button key={item.id} className={item.id === active.id ? 'on' : ''} aria-current={item.id === active.id ? 'page' : undefined} onClick={() => go(item.id)}>{item.title}</button>)}
          </div>
        ))}
        {groups.length === 0 && <p className="hr-muted">No setting matches.</p>}
      </nav>
      <label className="cset-pick">Section
        <select value={active.id} onChange={event => go(event.target.value)}>
          {groupSections(SECTIONS, '').map(group => <optgroup key={group.heading} label={group.heading}>{group.items.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</optgroup>)}
        </select>
      </label>
      <Active key={`${active.id}:${undone}`} {...props} />
      {resetting && <ConfirmDialog title="Reset to defaults?" body="This replaces everything in this section with the built-in values. Your saved settings stay until you press Save." confirmLabel="Reset" destructive
        onCancel={() => setResetting(null)} onConfirm={() => { const run = resetting; setResetting(null); run() }} />}
      {leaving && <ConfirmDialog title="Leave without saving?" body={`${active.title} has changes that are not saved.`} confirmLabel="Discard changes" cancelLabel="Stay" destructive
        onCancel={() => setLeaving(null)} onConfirm={() => { const id = leaving; setLeaving(null); dirtyRef.current = false; setDirty(false); onSection(id) }} />}
      {leavingPage && <ConfirmDialog title="Leave without saving?" body={`${active.title} has changes that are not saved.`} confirmLabel="Discard changes" cancelLabel="Stay" destructive
        onCancel={() => setLeavingPage(null)} onConfirm={() => { const proceed = leavingPage; setLeavingPage(null); dirtyRef.current = false; setDirty(false); proceed() }} />}
    </div></div>
  )
}
