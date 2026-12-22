import { useEffect, useMemo, useState } from 'react'
import { collection, doc, limit, onSnapshot, query, where, type DocumentData, type QueryConstraint } from 'firebase/firestore'
import { db } from '../firebase'
import type { Employee, HrRequest } from '../../functions/src/hr/types'

export type EmployeeRecord = Employee & { onboarding?: Record<string, boolean>; probationDays?: number; noticeDays?: number }
export type WithId<TData> = TData & { id: string }
export type LiveRows<TData> = { rows: WithId<TData>[]; loading: boolean; error: string }

const EMPTY_ERROR = ''

// Listens to one collection query while `enabled`; the key must change whenever the constraints do.
export function useCollection<TData>(path: string, constraints: QueryConstraint[], key: string, enabled = true): LiveRows<TData> {
  const [state, setState] = useState<LiveRows<TData>>({ rows: [], loading: enabled, error: EMPTY_ERROR })
  useEffect(() => {
    if (!enabled) {
      setState({ rows: [], loading: false, error: EMPTY_ERROR })
      return
    }
    setState(current => ({ ...current, loading: true }))
    return onSnapshot(
      query(collection(db, path), ...constraints),
      snapshot => setState({ rows: snapshot.docs.map(item => ({ ...(item.data() as TData), id: item.id })), loading: false, error: EMPTY_ERROR }),
      error => setState({ rows: [], loading: false, error: error.code === 'permission-denied' ? 'Not permitted' : 'Could not load. Check your connection.' }),
    )
  }, [path, key, enabled])
  return state
}

export type LiveDoc<TData> = { data: TData | null; loading: boolean; error: string }

export function useDocument<TData extends DocumentData>(path: string, id: string, enabled = true): LiveDoc<TData> {
  const [state, setState] = useState<LiveDoc<TData>>({ data: null, loading: enabled && Boolean(id), error: EMPTY_ERROR })
  useEffect(() => {
    if (!enabled || !id) {
      setState({ data: null, loading: false, error: EMPTY_ERROR })
      return
    }
    setState(current => ({ ...current, loading: true }))
    return onSnapshot(
      doc(db, path, id),
      snapshot => setState({ data: snapshot.exists() ? (snapshot.data() as TData) : null, loading: false, error: EMPTY_ERROR }),
      error => setState({ data: null, loading: false, error: error.code === 'permission-denied' ? 'Not permitted' : 'Could not load. Check your connection.' }),
    )
  }, [path, id, enabled])
  return state
}

export const monthRange = (month: string) => [`${month}-01`, `${month}-31`] as const

// Everyone listed may read the directory (names, managers), so it backs the org chart and manager pickers.
export const useEmployees = (enabled = true) => useCollection<EmployeeRecord>('hr_employees', [], 'all', enabled)

// The signed-in user's own record, found by login email.
export function useMyEmployee(email: string): { employee: WithId<EmployeeRecord> | null; loading: boolean; error: string } {
  const { rows, loading, error } = useCollection<EmployeeRecord>('hr_employees', [where('email', '==', email), limit(1)], email, Boolean(email))
  return { employee: rows[0] ?? null, loading, error }
}

export const useMyPrivate = <TData extends DocumentData>(empId: string) => useDocument<TData>('hr_private', empId, Boolean(empId))

export type AttendanceRecord = { empId: string; date: string; status: string; in?: number; out?: number; minutes: number; late: boolean; paid: number; source: string; email?: string; managerEmail?: string; locked?: boolean; correction?: { by: string; at: number; reason: string } }

// Self-service reads filter on the stored email (what the rules check); HR pages may filter on empId or read a whole month.
export type AttendanceScope = { email: string } | { empId: string } | { all: true }

export function useAttendance(scope: AttendanceScope, month: string, enabled = true) {
  const [from, to] = monthRange(month)
  const filter = 'email' in scope ? where('email', '==', scope.email) : 'empId' in scope ? where('empId', '==', scope.empId) : null
  const key = `${'email' in scope ? scope.email : 'empId' in scope ? scope.empId : '*'}|${month}`
  const constraints = [...(filter ? [filter] : []), where('date', '>=', from), where('date', '<=', to)]
  return useCollection<AttendanceRecord>('hr_attendance', constraints, key, enabled && !('email' in scope && !scope.email) && !('empId' in scope && !scope.empId))
}

export type RequestRecord = HrRequest & { createdAt?: number }

export const useMyRequests = (email: string) => useCollection<RequestRecord>('hr_requests', [where('employeeEmail', '==', email)], email, Boolean(email))

// Requests whose current person-step is me; role steps (HR/admin) show through useAllRequests for those staff.
export const useApprovalsForMe = (email: string) => useCollection<RequestRecord>('hr_requests', [where('approverEmails', 'array-contains', email), where('status', '==', 'pending')], email, Boolean(email))

// Open requests of any age plus the last 12 months. Two single-field queries, so no composite index.
export function useAllRequests(enabled: boolean): LiveRows<RequestRecord> {
  const [since] = useState(() => new Date().setFullYear(new Date().getFullYear() - 1))
  const open = useCollection<RequestRecord>('hr_requests', [where('status', '==', 'pending')], 'pending', enabled)
  const recent = useCollection<RequestRecord>('hr_requests', [where('createdAt', '>=', since)], String(since), enabled)
  const rows = useMemo(() => [...new Map([...recent.rows, ...open.rows].map(row => [row.id, row])).values()], [open.rows, recent.rows])
  return { rows, loading: open.loading || recent.loading, error: open.error || recent.error }
}

// Every leave request: balances count a whole leave year, including leave booked long before it starts.
export const useLeaveRequests = () => useCollection<RequestRecord>('hr_requests', [where('type', '==', 'leave')], 'leave')

export type PayslipRecord = { employeeId: string; email: string; month: string; released: boolean; gross: number; net: number; paidDays: number; lopDays: number; calendarDays: number; totalDeductions: number; pdfPath?: string }

// Employees only ever see released payslips; the released filter is required for the query to pass the rules.
export function useMyPayslips(email: string) {
  const live = useCollection<PayslipRecord>('hr_payslips', [where('email', '==', email), where('released', '==', true)], email, Boolean(email))
  const rows = useMemo(() => [...live.rows].sort((a, b) => b.month.localeCompare(a.month)), [live.rows])
  return { ...live, rows }
}

export type LetterRecord = { empId: string; email: string; title: string; path: string; issuedAt: number; issuedBy: string }
export const useMyLetters = (email: string) => useCollection<LetterRecord>('hr_letters', [where('email', '==', email)], email, Boolean(email))

export type AssetRecord = { empId: string; email: string; name: string; tag?: string; issuedOn?: string; returnedOn?: string; note?: string }
export const useMyAssets = (email: string) => useCollection<AssetRecord>('hr_assets', [where('email', '==', email)], email, Boolean(email))
