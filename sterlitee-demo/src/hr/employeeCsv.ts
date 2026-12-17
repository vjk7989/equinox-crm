import { EMPLOYEE_STATUSES, addDays, blankEmployee, isEmail, isIsoDate, newEmployeeId, toEmployeeDoc, type EmployeeForm } from './employeeForm'
import type { HrSettings } from './settings'

export const CSV_HEADERS = ['name', 'email', 'department', 'designation', 'joinDate', 'managerEmail', 'status', 'dob'] as const
export const MAX_CSV_ROWS = 2000

export const csvTemplate = (): string => `${CSV_HEADERS.join(',')}\n"Asha Rao",asha@example.com,Sales,Sales Executive,2026-01-15,,probation,1994-06-21\n`

// RFC 4180 style: quoted fields may hold commas, doubled quotes and line breaks.
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const input = text.replace(/^﻿/, '')
  for (let index = 0; index < input.length; index++) {
    const char = input[index]
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { field += '"'; index++ }
      else if (char === '"') quoted = false
      else field += char
    } else if (char === '"') quoted = true
    else if (char === ',') { row.push(field); field = '' }
    else if (char === '\n' || char === '\r') {
      if (char === '\r' && input[index + 1] === '\n') index++
      row.push(field)
      field = ''
      rows.push(row)
      row = []
    } else field += char
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row) }
  return rows.filter(cells => cells.some(cell => cell.trim() !== ''))
}

export type KnownEmployee = { id: string; email?: string; name?: string; joinDate?: string }

// Rows without an email are matched on name and join date, so re-uploading after a partial failure cannot duplicate them.
export const personKey = (name: string, joinDate: string) => `${name.trim().replace(/\s+/g, ' ').toLowerCase()}|${joinDate}`
export type CsvValues = { name: string; email: string; department: string; designation: string; joinDate: string; managerEmail: string; status: string; dob: string }
export type CsvRow = { line: number; values: CsvValues; state: 'ok' | 'skip' | 'error'; messages: string[] }
export type CsvPreview = { rows: CsvRow[]; headerError: string; unknownHeaders: string[] }

const clean = (value: string | undefined) => (value ?? '').trim()

export function previewEmployeeCsv(text: string, existing: KnownEmployee[], departments: string[], today: string): CsvPreview {
  const table = parseCsv(text)
  if (!table.length) return { rows: [], headerError: 'The file is empty', unknownHeaders: [] }
  const header = table[0].map(cell => clean(cell).toLowerCase())
  const index = (name: string) => header.indexOf(name.toLowerCase())
  const missing = ['name', 'joinDate'].filter(name => index(name) < 0)
  const unknownHeaders = table[0].map(clean).filter(cell => cell && !CSV_HEADERS.some(name => name.toLowerCase() === cell.toLowerCase()))
  if (missing.length) return { rows: [], headerError: `Missing column: ${missing.join(', ')}`, unknownHeaders }
  if (table.length - 1 > MAX_CSV_ROWS) return { rows: [], headerError: `Too many rows (limit ${MAX_CSV_ROWS})`, unknownHeaders }

  const takenEmails = new Set(existing.map(item => (item.email ?? '').toLowerCase()).filter(Boolean))
  const fileEmails = new Set<string>()
  const takenPeople = new Set(existing.filter(item => item.name && item.joinDate).map(item => personKey(item.name as string, item.joinDate as string)))
  const departmentSet = new Set(departments.map(item => item.toLowerCase()))
  const rows: CsvRow[] = table.slice(1).map((cells, offset) => {
    const get = (name: string) => clean(cells[index(name)])
    const values: CsvValues = { name: get('name'), email: get('email').toLowerCase(), department: get('department'), designation: get('designation'), joinDate: get('joinDate'), managerEmail: get('managerEmail').toLowerCase(), status: get('status').toLowerCase() || 'probation', dob: get('dob') }
    const messages: string[] = []
    if (!values.name) messages.push('Name is required')
    if (!isIsoDate(values.joinDate)) messages.push('joinDate must be YYYY-MM-DD')
    if (values.email && !isEmail(values.email)) messages.push('Email is not valid')
    if (!(EMPLOYEE_STATUSES as string[]).includes(values.status)) messages.push(`Status must be one of ${EMPLOYEE_STATUSES.join(', ')}`)
    if (values.dob && (!isIsoDate(values.dob) || values.dob >= today)) messages.push('dob must be a past date, YYYY-MM-DD')
    if (values.department && !departmentSet.has(values.department.toLowerCase())) messages.push(`Unknown department "${values.department}"`)
    if (values.managerEmail && !isEmail(values.managerEmail)) messages.push('managerEmail is not valid')
    if (values.managerEmail && values.managerEmail === values.email) messages.push('An employee cannot report to themselves')
    const line = offset + 2
    if (messages.length) return { line, values, state: 'error' as const, messages }
    if (values.email && (takenEmails.has(values.email) || fileEmails.has(values.email))) return { line, values, state: 'skip' as const, messages: ['Email already exists, skipped'] }
    if (!values.email && takenPeople.has(personKey(values.name, values.joinDate))) return { line, values, state: 'skip' as const, messages: ['Skipped: already imported (same name and join date)'] }
    if (values.email) fileEmails.add(values.email)
    takenPeople.add(personKey(values.name, values.joinDate))
    return { line, values, state: 'ok' as const, messages }
  })
  // A manager must already exist or appear earlier in the file, otherwise the reporting line cannot be linked.
  const known = new Set([...takenEmails])
  for (const row of rows) {
    if (row.state === 'ok' && row.values.managerEmail && !known.has(row.values.managerEmail)) { row.state = 'error'; row.messages.push('Manager not found: list the manager first or add them beforehand') }
    if (row.state === 'ok' && row.values.email) known.add(row.values.email)
  }
  return { rows, headerError: '', unknownHeaders }
}

export type ImportDoc = { id: string; doc: Record<string, unknown>; dob?: string }

// Only name, job and contact data become employee docs; dob goes to the restricted private doc and nothing else sensitive is imported.
export function buildImportDocs(rows: CsvRow[], existing: (KnownEmployee & { managerEmpId?: string })[], settings: HrSettings, now = Date.now()): ImportDoc[] {
  const idByEmail = new Map(existing.filter(item => item.email).map(item => [(item.email as string).toLowerCase(), item.id]))
  const docs: ImportDoc[] = []
  rows.filter(row => row.state === 'ok').forEach((row, index) => {
    const id = newEmployeeId(now + index)
    const form: EmployeeForm = {
      ...blankEmployee(settings, row.values.joinDate), name: row.values.name, email: row.values.email, department: row.values.department, designation: row.values.designation,
      status: row.values.status as EmployeeForm['status'], managerEmpId: idByEmail.get(row.values.managerEmail) ?? '',
      probationEnd: row.values.status === 'probation' ? addDays(row.values.joinDate, settings.probationDays) : '',
    }
    docs.push({ id, doc: { id, ...toEmployeeDoc(form, row.values.managerEmail) }, ...(row.values.dob ? { dob: row.values.dob } : {}) })
    if (row.values.email) idByEmail.set(row.values.email, id)
  })
  return docs
}
