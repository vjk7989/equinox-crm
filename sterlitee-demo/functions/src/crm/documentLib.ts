// Customer document templates: placeholder sets per kind + rendering. Pure.
import { fillTemplate, paragraphsOf } from '../hr/lettersLib'
import { pdfRupees } from './moneyLib'

export type DocumentKind = 'booking-confirmation' | 'allotment' | 'demand' | 'receipt' | 'possession' | 'design-change-quote'

const COMMON = ['entity.name', 'entity.address', 'project.name', 'customer.name', 'applicants', 'unit.no', 'booking.number', 'date'] as const
export const PLACEHOLDERS: Record<DocumentKind, readonly string[]> = {
  'booking-confirmation': [...COMMON, 'booking.date', 'booking.value'],
  allotment: [...COMMON, 'booking.value'],
  demand: [...COMMON, 'amount', 'dueOn', 'demand.number', 'demand.gst'],
  receipt: [...COMMON, 'amount', 'receipt.number', 'receipt.mode', 'receipt.reference', 'receipt.date', 'receipt.taxable', 'receipt.cgst', 'receipt.sgst'],
  possession: [...COMMON, 'possession.date', 'dlp.endsOn'],
  'design-change-quote': [...COMMON, 'amount', 'designChange.request'],
}
export const DOCUMENT_KINDS = Object.keys(PLACEHOLDERS) as DocumentKind[]

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
// "20 Dec 2026" in IST; date-only strings are taken as is. Empty/invalid -> ''.
export function formatDateIst(input: Date | string | undefined | null): string {
  if (!input) return ''
  let y: number, m: number, d: number
  if (typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)) {
    ;[y, m, d] = input.split('-').map(Number); m -= 1
    const chk = new Date(Date.UTC(y, m, d))
    if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== m || chk.getUTCDate() !== d) return ''
  } else {
    const t = new Date(input).getTime()
    if (!Number.isFinite(t)) return ''
    const s = new Date(t + 330 * 60_000)
    y = s.getUTCFullYear(); m = s.getUTCMonth(); d = s.getUTCDate()
  }
  return `${d} ${MONTHS[m]} ${y}`
}

export interface DocumentContext {
  entity?: { name?: string; address?: string }
  project?: { name?: string }
  customer?: { applicants?: { name?: string }[] }
  unit?: { no?: string }
  booking?: { number?: string; bookedOn?: string; agreedValuePaise?: number; possessionOn?: string; dlpEndsOn?: string }
  demand?: { number?: string; amountPaise?: number; dueOn?: string; gstPaise?: number }
  receipt?: { number?: string; amountPaise?: number; mode?: string; reference?: string; receivedOn?: string; taxablePaise?: number; cgstPaise?: number; sgstPaise?: number }
  designChange?: { request?: string; quotePaise?: number }
  now?: Date
}

const money = (p?: number) => (Number.isSafeInteger(p) ? pdfRupees(p as number) : '')
const joinNames = (names: string[]) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

// Values for every placeholder of the kind; missing data gives '' so the token stays visible.
export function buildValues(kind: DocumentKind, ctx: DocumentContext): Record<string, string> {
  const names = (ctx.customer?.applicants ?? []).map(a => (a.name ?? '').trim()).filter(Boolean)
  const amountPaise = kind === 'demand' ? ctx.demand?.amountPaise : kind === 'receipt' ? ctx.receipt?.amountPaise : ctx.designChange?.quotePaise
  const all: Record<string, string> = {
    'entity.name': ctx.entity?.name ?? '',
    'entity.address': ctx.entity?.address ?? '',
    'project.name': ctx.project?.name ?? '',
    'customer.name': names[0] ?? '',
    applicants: joinNames(names),
    'unit.no': ctx.unit?.no ?? '',
    'booking.number': ctx.booking?.number ?? '',
    'booking.date': formatDateIst(ctx.booking?.bookedOn),
    'booking.value': money(ctx.booking?.agreedValuePaise),
    date: formatDateIst(ctx.now ?? new Date()),
    amount: money(amountPaise),
    dueOn: formatDateIst(ctx.demand?.dueOn),
    'demand.number': ctx.demand?.number ?? '',
    'receipt.number': ctx.receipt?.number ?? '',
    'receipt.mode': ctx.receipt?.mode ?? '',
    'receipt.reference': ctx.receipt?.reference ?? '',
    'receipt.date': formatDateIst(ctx.receipt?.receivedOn),
    'receipt.taxable': money(ctx.receipt?.taxablePaise),
    'receipt.cgst': money(ctx.receipt?.cgstPaise),
    'receipt.sgst': money(ctx.receipt?.sgstPaise),
    'demand.gst': money(ctx.demand?.gstPaise),
    'possession.date': formatDateIst(ctx.booking?.possessionOn),
    'dlp.endsOn': formatDateIst(ctx.booking?.dlpEndsOn),
    'designChange.request': ctx.designChange?.request ?? '',
  }
  return Object.fromEntries(PLACEHOLDERS[kind].map(k => [k, all[k] ?? '']))
}

// fillTemplate only understands letter-only names, so known dotted names are aliased first.
// Unknown or empty placeholders are left untouched and stay visible in the output.
export function fillDocument(body: string, values: Record<string, string>): string {
  const alias: Record<string, string> = {}
  let text = body
  Object.entries(values).forEach(([key, value], i) => {
    if (value === '') return
    // letters-only alias: index encoded as letters (a-j), so hyphens/digits in keys are safe and unique
    const idx = String(i).replace(/\d/g, c => 'abcdefghij'[Number(c)])
    const a = 'qXzKv' + key.replace(/[^A-Za-z]/g, '') + 'Q' + idx
    alias[a] = value
    text = text.split(new RegExp(`\\{\\{\\s*${key.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}\\s*\\}\\}`)).join(`{{${a}}}`)
  })
  return fillTemplate(text, alias)
}

export function renderDocument(kind: DocumentKind, body: string, ctx: DocumentContext): { text: string; paragraphs: string[] } {
  const text = fillDocument(body, buildValues(kind, ctx))
  return { text, paragraphs: paragraphsOf(text) }
}
