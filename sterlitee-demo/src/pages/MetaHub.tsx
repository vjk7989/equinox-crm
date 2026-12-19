import { useState, type ComponentProps } from 'react'
import { Meta } from './Meta'
import { MetaAds } from './MetaAds'

const TABS = [{ id: 'leads', label: 'Leads & forms' }, { id: 'ads', label: 'Ad stats' }] as const

export function MetaHub(props: ComponentProps<typeof Meta>) {
  const [tab, setTab] = useState<typeof TABS[number]['id']>('leads')
  return (
    <>
      <div className="seg" role="group" aria-label="Meta sections">{TABS.map(item => <button key={item.id} type="button" className={tab === item.id ? 'on' : ''} onClick={() => setTab(item.id)}>{item.label}</button>)}</div>
      {tab === 'leads' ? <Meta {...props} /> : <MetaAds />}
    </>
  )
}
