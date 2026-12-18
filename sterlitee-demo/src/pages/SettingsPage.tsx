import type { ReactNode } from 'react'
import { Settings as SettingsIcon } from 'lucide-react'
import { TopBar } from '../ui'

type SettingsPageProps = { tabs: { id: string; label: string }[]; active: string; onTab: (id: string) => void; children: ReactNode }

export function SettingsPage({ tabs, active, onTab, children }: SettingsPageProps) {
  return (<>
    <TopBar title="Settings" icon={<SettingsIcon size={16} />} />
    <div className="cset-nav" role="tablist" aria-label="Settings" style={{ margin: '0 16px', flexDirection: 'row', flexWrap: 'wrap', position: 'static' }}>
      {tabs.map(tab => <button key={tab.id} role="tab" aria-selected={tab.id === active} className={tab.id === active ? 'on' : ''} onClick={() => onTab(tab.id)}>{tab.label}</button>)}
    </div>
    {children}
  </>)
}
