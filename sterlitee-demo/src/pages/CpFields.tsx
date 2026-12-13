import type { ReactNode } from 'react'
import { fmtDate } from '../data/util'

export function Field({ label, error, wide, children }: { label: string; error?: string; wide?: boolean; children: ReactNode }) {
  return <label className={'in' + (wide ? ' span2' : '')}><span>{label}</span>{children}{error && <em className="err">{error}</em>}</label>
}

export const formatStamp = (stamp: number) => (stamp ? fmtDate(new Date(stamp).toISOString()) : '—')

export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div className="fr"><label>{label}</label><div>{children || '—'}</div></div>
}
