const IST = 'Asia/Kolkata'
const part = (date: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-GB', { timeZone: IST, ...options }).format(date)
const day = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: IST }).format(date)

/** "Today 11:30", "Tomorrow 16:00" or "Sat 13 Dec, 11:30" (India time). A date-only value (exact midnight UTC) has no time part. */
export function whenLabel(value: unknown, now = new Date()): string {
  const date = new Date(String(value ?? ''))
  if (typeof value !== 'string' || value === '' || Number.isNaN(date.getTime())) return ''
  const hasTime = !(date.getUTCHours() === 0 && date.getUTCMinutes() === 0 && date.getUTCSeconds() === 0)
  const time = hasTime ? part(date, { hour: '2-digit', minute: '2-digit', hour12: false }) : ''
  const tomorrow = new Date(now.getTime() + 86400000)
  const label = day(date) === day(now) ? 'Today' : day(date) === day(tomorrow) ? 'Tomorrow' : part(date, { weekday: 'short', day: 'numeric', month: 'short' }).replace(',', '')
  return time ? (label === 'Today' || label === 'Tomorrow' ? `${label} ${time}` : `${label}, ${time}`) : label
}
