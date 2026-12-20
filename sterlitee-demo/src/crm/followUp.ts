import { dateWindow } from './recordConfig'

/** The follow-up day (YYYY-MM-DD, India time) that is `days` after today. */
export function followUpDay(days: number, now = new Date()): string {
  const [year, month, day] = dateWindow(now).min.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10)
}
