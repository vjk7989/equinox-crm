import type { ComponentType } from 'react'
import { CostSheetSection } from './crmSettings/CostSheetSection'
import { GoogleAdsSection } from './crmSettings/GoogleAdsSection'
import { WebsiteSection } from './crmSettings/WebsiteSection'
import { MetaSection } from './crmSettings/MetaSection'
import { TelephonySection } from './crmSettings/TelephonySection'
import { WhatsAppSection } from './crmSettings/WhatsAppSection'
import { MetaManageSection } from './crmSettings/MetaManageSection'
import { PermissionsSection } from './crmSettings/PermissionsSection'
import { DashboardSection } from './crmSettings/DashboardSection'
import { FormsSection } from './crmSettings/FormsSection'
import { CollectionsSection, DealsSection, InventorySection, LeadOptionsSection } from './crmSettings/ListSections'
import { CustomListsSection } from './crmSettings/CustomListsSection'
import { AssignmentSection } from './crmSettings/AssignmentSection'
import { ScoringSection } from './crmSettings/ScoringSection'
import { SchedulingSection } from './crmSettings/SchedulingSection'
import { QuestionnaireSection } from './crmSettings/QuestionnaireSection'
import { SystemSection } from './crmSettings/SystemSection'
import { approvalSections } from './crmSettings/approvalSections'
import { greSections } from './crmSettings/greSections'
import { inventorySections } from './crmSettings/inventorySections'
import { villaTypeSections } from './crmSettings/villaTypeSections'
import { TagsSection } from './crmSettings/TagsSection'
import type { SectionProps } from './crmSettings/section'
import '../styles/crm-settings.css'

export type CrmSection = { id: string; title: string; component: ComponentType<SectionProps> }

// Order is the order on the page.
export const SECTIONS: CrmSection[] = [
  { id: 'lead-options', title: 'Lead options', component: LeadOptionsSection },
  { id: 'deals', title: 'Deals', component: DealsSection },
  { id: 'inventory', title: 'Inventory', component: InventorySection },
  { id: 'tags', title: 'Tags', component: TagsSection },
  { id: 'custom-lists', title: 'Custom lists', component: CustomListsSection },
  { id: 'scheduling', title: 'Site visits & tasks', component: SchedulingSection },
  { id: 'scoring', title: 'Scoring', component: ScoringSection },
  { id: 'assignment', title: 'Assignment & escalation', component: AssignmentSection },
  { id: 'collections', title: 'Collections', component: CollectionsSection },
  { id: 'google-ads', title: 'Google Ads', component: GoogleAdsSection },
  { id: 'website', title: 'Website', component: WebsiteSection },
  { id: 'meta', title: 'Meta lead ads', component: MetaSection },
  { id: 'meta-manage', title: 'Meta management', component: MetaManageSection },
  { id: 'telephony', title: 'Telephony', component: TelephonySection },
  { id: 'whatsapp', title: 'WhatsApp', component: WhatsAppSection },
  { id: 'permissions', title: 'Permissions', component: PermissionsSection },
  { id: 'forms', title: 'Fields & forms', component: FormsSection },
  { id: 'dashboard', title: 'Dashboard', component: DashboardSection },
  { id: 'cost-sheet', title: 'Cost sheet', component: CostSheetSection },
  { id: 'questionnaire', title: 'Questionnaire', component: QuestionnaireSection },
  { id: 'system', title: 'System', component: SystemSection },
  ...inventorySections,
  ...villaTypeSections,
  ...approvalSections,
  ...greSections,
]

export const isSectionId = (value: string) => SECTIONS.some(section => section.id === value)

type CrmSettingsPageProps = SectionProps & { section: string; onSection: (id: string) => void }

// Admin-only page. Each section keeps its own draft and saves only its own part of the document.
export function CrmSettingsPage({ section, onSection, ...props }: CrmSettingsPageProps) {
  const active = SECTIONS.find(item => item.id === section) ?? SECTIONS[0]
  const Active = active.component
  return (
    <div className="pad"><div className="cset">
      <nav className="cset-nav" aria-label="Settings sections">
        {SECTIONS.map(item => <button key={item.id} className={item.id === active.id ? 'on' : ''} onClick={() => onSection(item.id)}>{item.title}</button>)}
      </nav>
      <Active key={active.id} {...props} />
    </div></div>
  )
}
