import type { MouseEvent, ReactNode } from 'react'
import './display.css'

type StatTileProps = { label: ReactNode; value: string | number; note?: ReactNode; tone?: 'bad'; pressed?: boolean; href?: string; onClick?: (event: MouseEvent<HTMLElement>) => void }

// Put tiles in a `.stat-grid` for two per row on phones.
export function StatTile({ label, value, note, tone, pressed, href, onClick }: StatTileProps) {
  const body = <><span className="stat-label">{label}</span><strong className="stat-value">{value}</strong>{note && <span className="stat-note">{note}</span>}</>
  const tile = 'stat-tile' + (tone === 'bad' ? ' stat-bad' : '') + (pressed ? ' on' : '')
  if (href) return <a className={tile + ' stat-act'} href={href} onClick={onClick}>{body}</a>
  if (onClick) return <button type="button" className={tile + ' stat-act'} aria-pressed={pressed} onClick={onClick}>{body}</button>
  return <div className={tile}>{body}</div>
}
