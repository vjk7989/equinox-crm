import type { ReactNode } from 'react'

export function TopBar({ title, icon, children }: { title: string; icon?: ReactNode; children?: ReactNode }) {
  return <div className="top"><div className="crumb">{icon}<b>{title}</b></div><div className="top-r">{children}</div></div>
}
