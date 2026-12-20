function grp(n: number) {
  const s = Math.round(n).toString()
  if (s.length <= 3) return s
  const last = s.slice(-3); let rest = s.slice(0, -3)
  rest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')
  return rest + ',' + last
}
export const inr = (n: number) => {
  if (!Number.isFinite(n)) return '–'
  const rounded = Math.round(n)
  return (rounded < 0 ? '-₹' : '₹') + grp(Math.abs(rounded))
}
// For money being recorded: whole rupees read as inr (₹4,29,32,480), an amount with paise shows both digits (₹1,000.50) so it is never misstated.
export const inrExact = (n: number) => {
  const cents = Math.round(Math.abs(n) * 100)
  const paise = cents % 100
  return (n < 0 ? '-₹' : '₹') + grp(Math.floor(cents / 100)) + (paise ? '.' + String(paise).padStart(2, '0') : '')
}
export const inrShort = (n: number) => {
  if (n >= 1e7) return '₹' + (n / 1e7).toFixed(2).replace(/\.?0+$/, '') + ' Cr'
  if (n >= 1e5) return '₹' + (n / 1e5).toFixed(n % 1e5 === 0 ? 0 : 1).replace(/\.0$/, '') + ' L'
  return '₹' + grp(n)
}
export const validPhone = (value: string) => {
  const digits = value.replace(/\D/g, '').length
  return /^[+\d\s]+$/.test(value) && digits >= 8 && digits <= 16
}
export const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
const IST = 'Asia/Kolkata'
type When = string | { seconds: number } | null | undefined
const toDate = (value: When) => {
  if (value === null || value === undefined || value === '') return null
  const d = new Date(typeof value === 'object' ? value.seconds * 1000 : value)
  return Number.isNaN(d.getTime()) ? null : d
}
export const fmtDate = (value: When) => toDate(value)?.toLocaleDateString('en-IN', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric' }) ?? '—'
export const fmtTime = (value: When) => toDate(value)?.toLocaleTimeString('en-IN', { timeZone: IST, hour: '2-digit', minute: '2-digit', hour12: true }) ?? '—'
// YYYY-MM-DD of the India calendar day; empty for an invalid time.
export const istDate = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA', { timeZone: IST })
}
// A date-only value (or exactly midnight UTC) carries no real time; showing it would read as 05:30 am in IST.
const NO_TIME = /^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?(Z|\+00:00)?)?$/
export const fmtDT = (value: When) => {
  if (!toDate(value)) return '—'
  if (typeof value === 'string' && NO_TIME.test(value)) return fmtDate(value)
  return fmtDate(value) + ', ' + fmtTime(value)
}
export const fmtRelative = (iso: string) => {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (Number.isNaN(minutes)) return ''
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days} d ago`
  const months = Math.round(days / 30)
  return months < 12 ? `${months} mo ago` : `${Math.round(months / 12)} y ago`
}
const pad = (n: number) => String(n).padStart(2, '0')
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const fmtStamp = (iso: string) => {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return '—'
  const part = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: IST, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(d).map(p => [p.type, p.value]))
  return `${part.day} ${MONTHS[Number(istDate(iso).slice(5, 7)) - 1]} ${part.year} ${part.hour}:${part.minute}:${part.second}`
}
export const toInputDate = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
export const toInputDateTime = (iso: string) => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${toInputDate(iso)}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export const fromInput = (value: string) => {
  const d = new Date(value.length === 10 ? `${value}T00:00:00` : value)
  return Number.isNaN(d.getTime()) ? '' : d.toISOString()
}
