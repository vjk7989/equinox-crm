import type { ReactNode } from 'react'
import './feedback.css'

export type BannerTone = 'info' | 'warn' | 'good' | 'bad'
const TONES: readonly string[] = ['info', 'warn', 'good', 'bad']

// A message that stays on screen while it is true. Only `bad` interrupts assistive tech.
export function Banner({ tone, children, action }: { tone: BannerTone; children: ReactNode; action?: { label: string; onClick: () => void } }) {
  const safeTone = TONES.includes(tone) ? tone : 'info'
  return (
    <div className={`banner banner-${safeTone}`} role={safeTone === 'bad' ? 'alert' : 'status'}>
      <span className="banner-msg">{children}</span>
      {action && <button type="button" className="btn" onClick={action.onClick}>{action.label}</button>}
    </div>
  )
}
