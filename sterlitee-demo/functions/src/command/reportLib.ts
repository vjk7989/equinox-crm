// Scheduled reports: the schedule's fields, when it is due, and the two file formats. Pure.
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { HttpsError } from 'firebase-functions/v2/https'
import { pdfText } from '../crm/costSheetPdfLib'
import { isEmail } from '../mailSettings'
import { BLOCKS, istDate, type Block } from './commandLib'

type Row = Record<string, any>

export type Schedule = {
  name: string
  blocks: Block[]
  format: 'pdf' | 'csv'
  frequency: 'daily' | 'weekly' | 'monthly'
  weekday: number // 0 is Sunday; weekly only
  monthDay: number // 1-28; monthly only
  time: string // India time, HH:MM
  recipients: string[]
  enabled: boolean
}

const IST_MS = 19_800_000

export function parseSchedule(raw: unknown): Schedule {
  const data = (raw ?? {}) as Row
  const bad = (what: string): never => {
    throw new HttpsError('invalid-argument', `${what} is not valid`)
  }
  const name = typeof data.name === 'string' ? data.name.replace(/[\r\n{}]+/g, ' ').trim() : ''
  if (!name || name.length > 80) bad('Name')
  const blocks: Block[] = Array.isArray(data.blocks) ? BLOCKS.filter(block => data.blocks.includes(block)) : []
  if (!blocks.length) bad('Report')
  if (data.format !== 'pdf' && data.format !== 'csv') bad('Format')
  if (!['daily', 'weekly', 'monthly'].includes(data.frequency)) bad('Frequency')
  const weekday = data.weekday ?? 1
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) bad('Weekday')
  const monthDay = data.monthDay ?? 1
  if (!Number.isInteger(monthDay) || monthDay < 1 || monthDay > 28) bad('Day of the month')
  if (typeof data.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(data.time)) bad('Time')
  const recipients = Array.isArray(data.recipients) ? [...new Set(data.recipients.map((email: unknown) => String(email).trim().toLowerCase()))] as string[] : []
  if (!recipients.length || recipients.length > 20 || !recipients.every(email => isEmail(email) && !email.includes('/') && !/^__.*__$/.test(email))) bad('Recipient list')
  if (typeof data.enabled !== 'boolean') bad('Enabled')
  return { name, blocks, format: data.format, frequency: data.frequency, weekday, monthDay, time: data.time, recipients, enabled: data.enabled }
}

export type Due = { date: string; at: number }

// Due from its time until India midnight. The run is every 15 minutes, so a time just before midnight is also
// taken up for an hour into the next date. One made after the time waits for the next one.
export function dueRun(schedule: Schedule & { createdAt?: number }, now: number): Due | null {
  if (!schedule.enabled) return null
  const [hours, minutes] = schedule.time.split(':').map(Number)
  for (const date of [istDate(now), istDate(now - 86_400_000)]) {
    const day = new Date(`${date}T00:00:00Z`)
    if (schedule.frequency === 'weekly' && day.getUTCDay() !== schedule.weekday) continue
    if (schedule.frequency === 'monthly' && day.getUTCDate() !== schedule.monthDay) continue
    const at = day.getTime() - IST_MS + (hours * 60 + minutes) * 60_000
    if (now < at || (schedule.createdAt ?? 0) > at || (date !== istDate(now) && now - at >= 3_600_000)) continue
    return { date, at }
  }
  return null
}

export const isDue = (schedule: Schedule & { createdAt?: number }, now: number): boolean => dueRun(schedule, now) !== null

export type Table = { block: Block; title: string; header: string[]; rows: (string | number)[][] }

const money = (paise: unknown) => ((Number(paise) || 0) / 100).toFixed(2)

// The command summary as tables. It holds no phone numbers.
export function tablesOf(data: Row): Table[] {
  const tables: Table[] = []
  const add = (block: Block, title: string, header: string[], rows: (string | number)[][]) => tables.push({ block, title, header, rows })
  if (data.sales) add('sales', 'Sales, last N days', ['Days', 'Bookings', 'Value Rs.'], data.sales.map((row: Row) => [row.days, row.bookings, money(row.valuePaise)]))
  if (data.collections) {
    add('collections', 'Collections: received in the last N days, due in the next N', ['Days', 'Collected Rs.', 'Due Rs.', 'Certified Rs.', 'Uncertified Rs.'],
      data.collections.windows.map((row: Row) => [row.days, money(row.collectedPaise), money(row.duePaise), money(row.certifiedPaise), money(row.uncertifiedPaise)]))
    add('collections', 'Overdue', ['Instalments', 'Amount Rs.'], [[data.collections.overdueCount, money(data.collections.overduePaise)]])
  }
  if (data.marketing) add('marketing', 'Marketing by month', ['Month', 'Leads', 'Visits', 'Bookings', 'Revenue Rs.', 'Spend Rs.'],
    data.marketing.months.map((row: Row) => [row.month, row.leads, row.visits, row.bookings, money(row.revenuePaise), money(row.spendPaise)]))
  if (data.people) add('people', `People, last ${data.people.days} days`, ['Person', 'Bookings', 'Visits done', 'Open tasks', 'Overdue tasks'],
    data.people.rows.map((row: Row) => [row.email, row.bookings, row.visitsDone, row.openTasks, row.overdueTasks]))
  if (data.exceptions) add('exceptions', 'Exceptions', ['Item', 'Count', 'Amount Rs.'], data.exceptions.map((row: Row) => [row.id, row.count, row.paise === undefined ? '' : money(row.paise)]))
  return tables
}

// A leading = + - @ would run as a formula in a spreadsheet.
const cell = (value: string | number) => `"${String(value).replace(/^(?=[=+\-@\t\r])/, "'").replace(/"/g, '""')}"`

const lines = (tables: Table[], join: (row: (string | number)[]) => string) => tables.flatMap(table => [table.title, join(table.header), ...table.rows.map(join), ''])

export const toCsv = (heading: string, tables: Table[], footer: string): Buffer =>
  Buffer.from('\uFEFF' + [cell(heading), '', ...lines(tables, row => row.map(cell).join(',')), cell(footer)].join('\r\n') + '\r\n', 'utf8')

export async function toPdf(heading: string, tables: Table[], footer: string): Promise<Buffer> {
  const doc = await PDFDocument.create()
  // A fixed-width font keeps the columns in line.
  const font = await doc.embedFont(StandardFonts.Courier)
  let page = doc.addPage([842, 595])
  let y = 550
  const widths = (row: (string | number)[]) => row.map((value, index) => String(value).padEnd(index ? 17 : 34)).join(' ')
  for (const line of [heading, '', ...lines(tables, widths), footer]) {
    if (y < 40) {
      page = doc.addPage([842, 595])
      y = 550
    }
    page.drawText(pdfText(line).slice(0, 150), { x: 36, y, size: 8.5, font })
    y -= 13
  }
  return Buffer.from(await doc.save())
}
