import type { ReactNode } from 'react'
import { Settings as SettingsIcon } from 'lucide-react'
import { TopBar } from '../ui'
import { Tabs } from '../ui/Tabs'

type SettingsPageProps = { tabs: { id: string; label: string }[]; active: string; onTab: (id: string) => void; children: ReactNode }

export function SettingsPage({ tabs, active, onTab, children }: SettingsPageProps) {
  return (<>
    <TopBar title="Settings" icon={<SettingsIcon size={16} />} />
    <Tabs tabs={tabs} active={active} onChange={onTab} label="Settings" />
    {children}
  </>)
}
