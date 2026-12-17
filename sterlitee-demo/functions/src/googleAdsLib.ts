export interface GoogleAdsLead {
  leadId: string
  formId: string
  campaignId: string
  isTest: boolean
  submitTime: string
  googleKey: string
  columns: { id: string; name: string; value: string }[]
}

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')

export function parsePayload(body: unknown): GoogleAdsLead | null {
  if (!body || typeof body !== 'object') return null
  const b = body as Record<string, unknown>
  const leadId = str(b.lead_id)
  if (!leadId) return null
  const data = Array.isArray(b.user_column_data) ? b.user_column_data : []
  const columns = data
    .map(c => c as Record<string, unknown>)
    .filter(c => c && typeof c === 'object')
    .map(c => ({ id: str(c.column_id).toUpperCase(), name: str(c.column_name), value: str(c.string_value) }))
    .filter(c => c.value && (c.id || c.name))
  return { leadId, formId: str(b.form_id), campaignId: str(b.campaign_id), isTest: b.is_test === true || b.is_test === 'true', submitTime: str(b.lead_submit_time), googleKey: str(b.google_key), columns }
}

const STANDARD = new Set(['FULL_NAME', 'FIRST_NAME', 'LAST_NAME', 'PHONE_NUMBER', 'EMAIL', 'CITY'])

export function mapColumns(columns: GoogleAdsLead['columns']): { name: string; phone: string; email: string; city: string; custom: { q: string; a: string }[] } {
  const get = (id: string) => columns.find(c => c.id === id)?.value ?? ''
  const phone = normalisePhone(get('PHONE_NUMBER'))
  const name = get('FULL_NAME') || [get('FIRST_NAME'), get('LAST_NAME')].filter(Boolean).join(' ') || (phone ? `Google Ads lead ${phone.slice(-4)}` : 'Google Ads lead')
  return {
    name,
    phone,
    email: get('EMAIL').toLowerCase(),
    city: get('CITY'),
    custom: columns.filter(c => !STANDARD.has(c.id)).map(c => ({ q: c.name || c.id, a: c.value })),
  }
}

export function normalisePhone(raw: string): string {
  let d = raw.replace(/\D/g, '')
  if (d.length > 10 && d.startsWith('00')) d = d.slice(2)
  if (d.length > 10 && d.startsWith('0')) d = d.slice(1)
  if (d.length > 10 && d.startsWith('91')) d = d.slice(2)
  return d
}

export function istDate(d: Date = new Date()): string {
  return new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10)
}

// Round robin that skips people who are away today. The pointer still moves past whoever is chosen, and if everyone is away the normal order applies.
export function pickAssignee(assignees: unknown, nextIndex: unknown, away: ReadonlySet<string> = new Set()): { exec: string; nextIndex: number } {
  const list = Array.isArray(assignees) ? assignees.filter((a): a is string => typeof a === 'string' && !!a) : []
  const i = typeof nextIndex === 'number' && nextIndex >= 0 ? Math.floor(nextIndex) : 0
  if (!list.length) return { exec: '', nextIndex: i }
  for (let step = 0; step < list.length; step++) {
    const name = list[(i + step) % list.length]
    if (!away.has(name)) return { exec: name, nextIndex: i + step + 1 }
  }
  return { exec: list[i % list.length], nextIndex: i + 1 }
}

type LeaveRow = { employeeEmail?: unknown; status?: unknown; type?: unknown; payload?: { from?: unknown; to?: unknown; halfDay?: unknown } }
type AttendanceRow = { empId?: unknown; status?: unknown; source?: unknown }
type StaffRow = { id: string; email?: unknown; crmName?: unknown; name?: unknown }

// CRM names of staff who are on approved leave today, or whom HR marked absent today. Half-day leave does not take someone off the rota.
export function awayToday(today: string, leave: LeaveRow[], attendance: AttendanceRow[], staff: StaffRow[]): Set<string> {
  const crmNameOf = (person: StaffRow | undefined) => (typeof person?.crmName === 'string' && person.crmName.trim() ? person.crmName.trim() : typeof person?.name === 'string' ? person.name.trim() : '')
  const away = new Set<string>()
  const onLeave = new Set(
    leave
      .filter(item => item.type === 'leave' && item.status === 'approved' && item.payload?.halfDay !== true && typeof item.payload?.from === 'string' && typeof item.payload?.to === 'string' && item.payload.from <= today && item.payload.to >= today)
      .map(item => String(item.employeeEmail ?? '').toLowerCase()),
  )
  const absent = new Set(attendance.filter(item => item.source === 'hr' && (item.status === 'absent' || item.status === 'leave')).map(item => String(item.empId ?? '')))
  for (const person of staff) {
    if (onLeave.has(String(person.email ?? '').toLowerCase()) || absent.has(person.id)) {
      const name = crmNameOf(person)
      if (name) away.add(name)
    }
  }
  return away
}
