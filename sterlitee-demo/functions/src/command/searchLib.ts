// Global search: what was typed, what a result may show. Pure.
type Row = Record<string, unknown>

// The same masking as src/crm/mask.ts: digits of any script, first two and last two of the last ten.
const ascii = (text: string) => text.replace(/\p{Nd}/gu, digit => {
  const code = digit.codePointAt(0)!
  let zero = code
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1
  return String((code - zero) % 10)
})
export const maskPhone = (value: unknown): string => {
  const text = String(value ?? '')
  const digits = ascii(text).replace(/\D/g, '').slice(-10)
  if (!digits) return text
  return digits.length < 6 ? 'x'.repeat(digits.length) : digits.slice(0, 2) + 'x'.repeat(digits.length - 4) + digits.slice(-2)
}
const NUMBER_RUN = /\+?\p{Nd}(?:[\s().-]?\p{Nd}){9,14}/gu
// The record's own numbers, however they are written in a name: as ownNumbers in src/crm/mask.ts, with any punctuation between digits.
const ownRun = (numbers: unknown[]): RegExp | null => {
  const own = numbers.flatMap(value => ascii(String(value ?? '')).split(/[,/;|&]|\bor\b|\band\b/i)).map(part => part.replace(/\D/g, '').slice(-10)).filter(digits => digits.length >= 6)
  return own.length ? new RegExp(`(?:\\+\\d{1,3}[\\s().-]*)?(?:${own.map(digits => [...digits].join('[^\\p{L}\\p{N}]{0,3}')).join('|')})`, 'gu') : null
}
export const maskText = (masked: boolean, value: unknown, numbers: unknown[] = []): string => {
  let text = String(value ?? '')
  if (!masked) return text
  const own = ownRun(numbers)
  const plain = ascii(text)
  if (own && plain.search(own) >= 0) text = plain.replace(own, run => maskPhone(run))
  return text.replace(NUMBER_RUN, run => maskPhone(run))
}

export function parseQuery(raw: unknown) {
  const text = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, 60) : ''
  const digits = /^[+\d\s().-]+$/.test(text) ? text.replace(/\D/g, '') : ''
  return { text, lower: text.toLowerCase(), phone: digits.length >= 4 ? digits.slice(-10) : '' }
}

// A masked role must not learn a number by searching for it.
export const asksForNumber = (text: string): boolean => /\d{5,}/.test(ascii(text).replace(/[\s().+-]/g, ''))

// Stored text is matched by prefix and Firestore compares case, so the usual ways of writing it are tried.
export const cases = (text: string): string[] => [...new Set([text, text.toLowerCase(), text.toLowerCase().replace(/(^|\s)\p{L}/gu, start => start.toUpperCase())])]

export type Hit = { kind: string; id: string; title: string; subtitle: string; phone?: string }

export type Kind = {
  kind: string
  collection: string
  title: (row: Row) => unknown
  subtitle: (row: Row) => unknown
  email?: (row: Row) => unknown
  phone?: (row: Row) => unknown
  // Fields an unscoped search matches by prefix.
  names: string[]
}

// Every number the record itself holds.
const numbersOf = (row: Row, phone: string): unknown[] => [
  phone, row.phone, row.altPhone,
  ...(Array.isArray(row.phones) ? row.phones : []),
  ...(Array.isArray(row.applicants) ? (row.applicants as Row[]).map(applicant => applicant?.phone) : []),
]

// The match is made on the text as this person sees it.
export function hitOf(kind: Kind, row: Row & { id: string }, query: ReturnType<typeof parseQuery>, masked: boolean): Hit | null {
  const phone = String(kind.phone?.(row) ?? '')
  const numbers = numbersOf(row, phone)
  const title = maskText(masked, kind.title(row), numbers)
  const email = maskText(masked, kind.email?.(row), numbers)
  const found = [title, email].some(value => value.toLowerCase().includes(query.lower)) || (!masked && query.phone !== '' && phone.replace(/\D/g, '').includes(query.phone))
  if (!found || row.archived === true || row.archived === 1) return null
  return { kind: kind.kind, id: row.id, title, subtitle: maskText(masked, kind.subtitle(row), numbers), ...(phone ? { phone: masked ? maskPhone(phone) : phone } : {}) }
}
