import { useState } from 'react'
import { Scale } from 'lucide-react'
import { istDate } from '../../functions/src/command/commandLib'
import { sanitizeEntities } from '../../functions/src/crm/entityLib'
import { useCrmSettings } from '../crm/crmSettings'
import type { Staff } from '../crm/staff'
import '../styles/crm-settings.css'
import '../styles/hr.css'
import { TopBar } from '../ui'
import { Tabs } from '../ui/Tabs'
import { DocumentsPanel } from './DocumentsPanel'
import './legal.css'
import { LegalSettingsPanel } from './LegalSettingsPanel'
import { RegisterPanel } from './RegisterPanel'
import type { Choices } from './legalTypes'

type Tab = 'documents' | 'obligation' | 'case' | 'settings'
type LegalProps = { isAdmin: boolean; staff: Staff[]; roles: { id: string; label: string }[]; subjects?: Choices }

// The server decides who sees what; a record hidden from someone looks exactly like one that does not exist.
export function Legal({ isAdmin, staff, roles, subjects = {} }: LegalProps) {
  const settings = useCrmSettings()
  const [tab, setTab] = useState<Tab>('documents')
  const companies = sanitizeEntities((settings as { entities?: unknown }).entities).map(row => ({ id: row.id, label: row.name }))
  const shared = { choices: { ...subjects, project: settings.lists.projects, company: companies }, staff, isAdmin }
  const tabs: { id: Tab; label: string }[] = [{ id: 'documents', label: 'Documents' }, { id: 'obligation', label: 'Obligations' }, { id: 'case', label: 'Cases' }]
  return (<>
    <TopBar title="Legal" icon={<Scale size={16} />} />
    <div className="pad legal-wrap">
      <Tabs label="Legal views" active={tab} onChange={setTab} tabs={isAdmin ? [...tabs, { id: 'settings', label: 'Settings' }] : tabs} />
      {tab === 'documents' && <DocumentsPanel {...shared} />}
      {(tab === 'obligation' || tab === 'case') && <RegisterPanel key={tab} kind={tab} today={istDate(Date.now())} {...shared} />}
      {tab === 'settings' && <LegalSettingsPanel roles={roles} />}
    </div>
  </>)
}
