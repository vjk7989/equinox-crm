// Pure date helpers for the HR dashboard tiles (birthdays come from the server's upcomingCelebrations). Dates are 'YYYY-MM-DD' IST calendar dates.
const DAY_MS = 86400000
const toMs = (date: string) => Date.parse(date + 'T00:00:00Z')
const fromMs = (ms: number) => new Date(ms).toISOString().slice(0, 10)
export const addDaysTo = (date: string, days: number): string => fromMs(toMs(date) + days * DAY_MS)

export type LeaveRequestLike = { type: string; status: string; employeeEmail: string; payload: { from?: string; to?: string; halfDay?: boolean } }
export type Absence = { email: string; from: string; to: string; halfDay: boolean }

// Approved leave (comp-off leave is a leave request too) that overlaps the window.
export function outOn(requests: LeaveRequestLike[], from: string, to: string): Absence[] {
  return requests
    .filter(request => request.type === 'leave' && request.status === 'approved' && request.payload.from && request.payload.to && request.payload.from <= to && request.payload.to >= from)
    .map(request => ({ email: request.employeeEmail.toLowerCase(), from: request.payload.from as string, to: request.payload.to as string, halfDay: request.payload.halfDay === true }))
    .sort((a, b) => a.from.localeCompare(b.from))
}
