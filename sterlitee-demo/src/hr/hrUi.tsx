import type { ReactNode } from 'react'
import { weekdayOf } from '../../functions/src/hr/attendanceLib'
import type { RequestRecord } from './store'

export const todayIst = () => new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 10)
export const monthOf = (date: string) => date.slice(0, 7)
export const shiftMonth = (month: string, delta: number): string => {
  const [year, index] = month.split('-').map(Number)
  const date = new Date(Date.UTC(year, index - 1 + delta, 1))
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}
export const monthLabel = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' })
export const daysInMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate()
export const timeOf = (instant?: number) => (instant ? new Date(instant).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '—')
export const money = (value: number) => 'Rs. ' + Math.round(value).toLocaleString('en-IN')

export type Tone = 'good' | 'warn' | 'bad' | 'mute' | 'info'
export const Pill = ({ tone = 'mute', children }: { tone?: Tone; children: ReactNode }) => <span className={'hr-pill ' + tone}>{children}</span>

export function Tabs<TId extends string>({ tabs, active, onChange }: { tabs: { id: TId; label: string }[]; active: TId; onChange: (id: TId) => void }) {
  return (
    <div className="hr-tabs" role="tablist">
      {tabs.map(tab => <button key={tab.id} role="tab" aria-selected={tab.id === active} className={tab.id === active ? 'on' : ''} onClick={() => onChange(tab.id)}>{tab.label}</button>)}
    </div>
  )
}

export const Empty = ({ children }: { children: ReactNode }) => <p className="hr-empty">{children}</p>

export const STATUS_TONE: Record<string, Tone> = { pending: 'warn', approved: 'good', rejected: 'bad', present: 'good', late: 'warn', 'half-day': 'warn', absent: 'bad', leave: 'info', 'half-leave': 'info', holiday: 'mute', 'weekly-off': 'mute' }

export const REQUEST_LABELS: Record<string, string> = { leave: 'Leave', advance: 'Advance', reimbursement: 'Reimbursement', resignation: 'Resignation', probation: 'Probation review', revision: 'Salary revision', requisition: 'Requisition', regularize: 'Attendance fix', compoff: 'Comp-off claim', incentive: 'Incentive' }

// One readable line per request so inboxes do not need type-specific layouts.
export function describeRequest(request: Pick<RequestRecord, 'type' | 'payload'>): string {
  const payload = request.payload as Record<string, any>
  switch (request.type) {
    case 'leave': return `${payload.days ?? ''} day(s), ${payload.from ?? ''}${payload.to && payload.to !== payload.from ? ' to ' + payload.to : ''}${payload.reason ? ' - ' + payload.reason : ''}`
    case 'advance': return `${money(Number(payload.amount) || 0)} in ${payload.instalments ?? 1} instalment(s)${payload.reason ? ' - ' + payload.reason : ''}`
    case 'reimbursement': return `${money(Number(payload.amount) || 0)} - ${payload.description ?? ''}`
    case 'resignation': return `Last working day ${payload.lastWorkingDay ?? 'per notice period'}${payload.reason ? ' - ' + payload.reason : ''}`
    case 'probation': return `Outcome: ${payload.outcome ?? ''}${payload.note ? ' - ' + payload.note : ''}`
    case 'revision': return `Effective ${payload.effectiveDate ?? ''}${payload.reason ? ' - ' + payload.reason : ''}`
    case 'requisition': return `${payload.title ?? ''}${payload.department ? ' (' + payload.department + ')' : ''}, ${payload.openings ?? 1} opening(s)`
    case 'regularize': return `${payload.date ?? ''}, ${payload.in ?? ''} to ${payload.out ?? ''}${payload.reason ? ' - ' + payload.reason : ''}`
    case 'compoff': return `Worked ${payload.date ?? ''}${payload.halfDay ? ' (half day)' : ''}${payload.reason ? ' - ' + payload.reason : ''}`
    case 'incentive': return `${money(Number(payload.amount) || 0)} for ${payload.month ?? ''}${payload.label ? ' - ' + payload.label : ''}`
    default: return ''
  }
}

export type CalendarDay = { status: string; late?: boolean; locked?: boolean }

export function MonthCalendar({ month, days, holidays, onPick }: { month: string; days: Map<string, CalendarDay>; holidays: Map<string, string>; onPick?: (date: string) => void }) {
  const dates = Array.from({ length: daysInMonth(month) }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`)
  return (
    <>
      <div className="hr-cal">
        {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((label, index) => <i key={index} className="hr-cal-h">{label}</i>)}
        {Array.from({ length: weekdayOf(`${month}-01`) }, (_, index) => <i key={'b' + index} />)}
        {dates.map(date => {
          const row = days.get(date)
          const holiday = holidays.get(date)
          const status = row?.status ?? (holiday ? 'holiday' : '')
          const Cell = onPick ? 'button' : 'div'
          return (
            <Cell key={date} className={'hr-cal-d ' + (status ? 'is-' + status : '')} title={holiday ?? row?.status ?? ''} {...(onPick ? { onClick: () => onPick(date), type: 'button' as const } : {})}>
              <b>{Number(date.slice(8))}{row?.locked ? ' \u{1F512}' : ''}</b>
              {row && <span>{row.late ? 'late' : row.status}</span>}
              {!row && holiday && <span>{holiday}</span>}
            </Cell>
          )
        })}
      </div>
      <div className="hr-legend">{['present', 'late', 'half-day', 'absent', 'leave', 'holiday', 'weekly-off'].map(status => <span key={status}><i className={'is-' + status} />{status}</span>)}</div>
    </>
  )
}
