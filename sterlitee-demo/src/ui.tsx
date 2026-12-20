import type { CSSProperties, ReactNode } from 'react'

const CHIP: Record<string, string> = { New: 'blue', Contacted: 'purple', 'Site Visit Scheduled': 'orange', 'Site Visit Done': 'turquoise', Negotiation: 'yellow', Booked: 'red', Lost: 'red', Available: 'green', Hold: 'yellow', 'Not released': 'gray', Sold: 'gray', Scheduled: 'blue', Completed: 'green', 'No-show': 'red', Rescheduled: 'orange', Paid: 'green', Due: 'yellow', Overdue: 'red', Enquiry: 'blue', 'Site Visit': 'purple', 'Token Paid': 'orange', Agreement: 'turquoise', Registration: 'pink', Possession: 'green', Active: 'green', Invited: 'yellow', Deactivated: 'red', Admin: 'purple', 'Sales Manager': 'blue', 'Sales Executive': 'turquoise', Accounts: 'orange', 'Channel Partner': 'pink', 'Sign in': 'green', 'Failed sign-in': 'red', 'Sign out': 'gray', 'Role switch': 'blue', 'Forced sign-out': 'orange', 'Data reset': 'purple' }
const PAL = ['blue', 'purple', 'orange', 'turquoise', 'pink', 'gray', 'yellow']
export const chipColor = (v: string) => CHIP[v] ?? PAL[[...String(v)].reduce((s, c) => s + c.charCodeAt(0), 0) % PAL.length]
export const Chip = ({ v, color }: { v: string; color?: string }) => <span className={'chip c-' + (color ?? chipColor(v))}><i />{v}</span>

export const initials = (n: string) => n.split(' ').map(x => x[0]).slice(0, 2).join('')

const ASSET = (file: string) => import.meta.env.BASE_URL + file

export function Logo({ size = 22 }: { size?: number }) {
  return <img src={ASSET('brand-mark.png')} alt="" width={Math.round(size * 1.36)} height={size} className="logo-mark" />
}

export function Wordmark({ height = 40 }: { height?: number }) {
  return <img src={ASSET('brand-logo-h.png')} alt="Sterlitee" height={height} className="logo-h" />
}

export function RegalParkLogo({ height = 56 }: { height?: number }) {
  return <img src={ASSET('regal-park-logo.png')} alt="Regal Park" height={height} />
}

export function TopBar({ title, icon, children }: { title: string; icon?: ReactNode; children?: ReactNode }) {
  return <div className="top"><div className="crumb">{icon}<b>{title}</b></div><div className="top-r">{children}</div></div>
}

// A list or page with nothing to show: say why, and offer the way forward.
export function EmptyState({ message, action }: { message: string; action?: { label: string; onClick: () => void } }) {
  return <div className="empty" role="status"><p>{message}</p>{action && <button type="button" className="btn pri" onClick={action.onClick}>{action.label}</button>}</div>
}

const SHIMMER = '@keyframes sk-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}'
const bar = (width: string): CSSProperties => ({ height: 12, width, borderRadius: 4, background: 'linear-gradient(90deg,var(--line) 25%,var(--canvas) 50%,var(--line) 75%)', backgroundSize: '200% 100%', animation: 'sk-shimmer 1.4s linear infinite' })

// Placeholder shown until the first snapshot of a record collection arrives.
export function SkeletonRows({ rows = 8, label = 'Loading' }: { rows?: number; label?: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} style={{ padding: 12, display: 'grid', gap: 14 }}>
      <style>{SHIMMER}</style>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: 16 }}>{['70%', '60%', '50%', '40%'].map(width => <div key={width} style={bar(width)} />)}</div>
      ))}
    </div>
  )
}

export function SkeletonCards({ cards = 6, label = 'Loading' }: { cards?: number; label?: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} style={{ display: 'grid', gap: 8, padding: 12 }}>
      <style>{SHIMMER}</style>
      {Array.from({ length: cards }, (_, index) => (
        <div key={index} className="card" style={{ cursor: 'default', display: 'grid', gap: 8 }}><div style={bar('60%')} /><div style={bar('40%')} /></div>
      ))}
    </div>
  )
}
