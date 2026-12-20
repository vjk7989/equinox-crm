import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { Panel } from '../../ui/Panel'
import { Select } from '../../ui/Select'
import { DEFAULT_BOOKINGS, ROLE_IDS, ROLE_KEYS, sanitizeBookings, type AllocationOrder, type BookingSettings, type RoleKey } from '../../../functions/src/crm/bookingSettingsLib'
import { NumberField, TextField, Toggle } from './bookingFields'
import { SectionFrame, useDraft, type SectionProps } from './section'

export type RowDraft = { key: string; track: string; needsCertification: boolean }
export type BookingDraft = {
  before: string
  after: string
  buckets: string
  dlpMonths: string
  allocationOrder: AllocationOrder
  recipients: string
  roles: Record<RoleKey, string[]>
  requireChecklist: boolean
  rows: RowDraft[]
}

const ROLE_LABELS: Record<RoleKey, string> = {
  confirm: 'Confirm or cancel a booking', recordReceipt: 'Record a receipt', certify: 'Certify a milestone', issueDocument: 'Issue a letter or document', kycVerify: 'Verify or waive KYC', handover: 'Record handover',
}
const TRACKS = [{ value: '', label: 'No track' }, { value: 'ats', label: 'Agreement to sell (ATS)' }, { value: 'atb', label: 'Agreement to build (ATB)' }]
const list = (values: number[]) => values.join(', ')

export function draftOf(settings: BookingSettings): BookingDraft {
  const keys = [...new Set([...Object.keys(settings.rowTrack), ...Object.keys(settings.rowNeedsCertification)])]
  return {
    before: list(settings.reminders.before), after: list(settings.reminders.after), buckets: list(settings.ageingBuckets), dlpMonths: String(settings.dlpMonths),
    allocationOrder: settings.allocationOrder, recipients: settings.overdueRecipients.join(', '),
    roles: Object.fromEntries(ROLE_KEYS.map(key => [key, [...settings.roles[key]]])) as Record<RoleKey, string[]>,
    requireChecklist: settings.handover.requireChecklist,
    rows: keys.map(key => ({ key, track: settings.rowTrack[key] ?? '', needsCertification: settings.rowNeedsCertification[key] === true })),
  }
}

// A list typed as "1, 3, 7": whole numbers only, so a typo is shown instead of being silently dropped by the server.
export function parseDays(raw: string, min: number, max: number): number[] | null {
  const parts = raw.split(/[\s,]+/).filter(Boolean)
  const numbers = parts.map(Number)
  return parts.every(part => /^\d+$/.test(part)) && numbers.every(n => n >= min && n <= max) ? [...new Set(numbers)].sort((a, b) => a - b) : null
}

const emails = (raw: string) => [...new Set(raw.split(/[\s,;]+/).map(item => item.trim().toLowerCase()).filter(Boolean))]

export function draftErrors(draft: BookingDraft): string[] {
  const errors: string[] = []
  if (!parseDays(draft.before, 0, 365)) errors.push('Reminders before the due date: whole days from 0 to 365, separated by commas')
  if (!parseDays(draft.after, 0, 365)) errors.push('Reminders after the due date: whole days from 0 to 365, separated by commas')
  const buckets = parseDays(draft.buckets, 1, 3650)
  if (!buckets || !buckets.length) errors.push('Ageing buckets: at least one whole number of days, separated by commas')
  const dlp = Number(draft.dlpMonths.trim())
  if (!/^\d+$/.test(draft.dlpMonths.trim()) || dlp > 120) errors.push('Defect liability period: whole months from 0 to 120')
  const bad = emails(draft.recipients).find(item => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item))
  if (bad) errors.push(`Overdue alert recipients: "${bad}" is not an email address`)
  const keys = draft.rows.map(row => row.key.trim())
  if (keys.some(key => !key)) errors.push('Every payment row needs a key')
  if (new Set(keys.filter(Boolean)).size !== keys.filter(Boolean).length) errors.push('Payment row keys must be different')
  return errors
}

// Only the parts this section owns; templates are left as they are saved.
export function patchOf(draft: BookingDraft): Partial<BookingSettings> {
  const rows = draft.rows.filter(row => row.key.trim())
  return {
    reminders: { before: parseDays(draft.before, 0, 365) ?? [], after: parseDays(draft.after, 0, 365) ?? [] },
    ageingBuckets: parseDays(draft.buckets, 1, 3650) ?? [],
    dlpMonths: Number(draft.dlpMonths),
    allocationOrder: draft.allocationOrder,
    overdueRecipients: emails(draft.recipients),
    roles: Object.fromEntries(ROLE_KEYS.map(key => [key, [...new Set(['admin', ...draft.roles[key]])]])) as Record<RoleKey, string[]>,
    handover: { requireChecklist: draft.requireChecklist },
    rowTrack: Object.fromEntries(rows.filter(row => row.track).map(row => [row.key.trim(), row.track])),
    rowNeedsCertification: Object.fromEntries(rows.filter(row => row.needsCertification).map(row => [row.key.trim(), true])),
  }
}

export function BookingSettingsSection({ settings, save, notify, roles }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(draftOf(settings.bookings))
  const errors = draftErrors(draft)
  const roleLabel = (id: string) => roles.find(role => role.id === id)?.label ?? id
  const set = (patch: Partial<BookingDraft>) => setDraft({ ...draft, ...patch })
  const setRow = (index: number, patch: Partial<RowDraft>) => set({ rows: draft.rows.map((row, at) => (at === index ? { ...row, ...patch } : row)) })
  const toggleRole = (key: RoleKey, id: string, on: boolean) => set({ roles: { ...draft.roles, [key]: on ? [...draft.roles[key], id] : draft.roles[key].filter(item => item !== id) } })
  const onSave = () => {
    save(current => ({ ...current, bookings: sanitizeBookings({ ...current.bookings, ...patchOf(draft) }) }))
    notify('Saved')
  }
  return (
    <SectionFrame title="Booking settings" hint="Who may do what on a booking, when reminders go out, how overdue amounts are grouped, and how payment rows map to agreements."
      dirty={dirty} errors={errors} onSave={onSave} onReset={() => setDraft(draftOf(DEFAULT_BOOKINGS))}>
      <Panel title="Who can do what">
        <p className="hr-muted">Admin can always do everything. Executives only ever see their own bookings.</p>
        <div className="bk-roles">
          {ROLE_KEYS.map(key => (
            <fieldset key={key} className="bk-role-group">
              <legend>{ROLE_LABELS[key]}</legend>
              {ROLE_IDS.map(id => <Toggle key={id} label={roleLabel(id)} checked={id === 'admin' || draft.roles[key].includes(id)} disabled={id === 'admin'} onChange={on => toggleRole(key, id, on)} />)}
            </fieldset>
          ))}
        </div>
      </Panel>
      <Panel title="Handover">
        <Toggle label="Every checklist item must be ticked before possession is recorded" checked={draft.requireChecklist} onChange={value => set({ requireChecklist: value })} />
        {!draft.requireChecklist && <Banner tone="info">Possession can be recorded with items unticked. They are noted on the booking.</Banner>}
        <NumberField label="Defect liability period (months)" required value={draft.dlpMonths} onChange={value => set({ dlpMonths: value })} hint="Counted from the possession date; 0 means none" />
      </Panel>
      <Panel title="Reminders and ageing">
        <div className="cset-grid">
          <TextField label="Remind before due (days)" required value={draft.before} onChange={value => set({ before: value })} hint="For example 1, 3, 7" />
          <TextField label="Remind after due (days)" required value={draft.after} onChange={value => set({ after: value })} hint="For example 1, 7, 15" />
          <TextField label="Ageing buckets (days overdue)" required value={draft.buckets} onChange={value => set({ buckets: value })} hint="30, 60, 90 gives 0-30, 31-60, 61-90 and 90+" />
        </div>
        <TextField label="Overdue alert recipients" multiline value={draft.recipients} onChange={value => set({ recipients: value })} hint="Email addresses, separated by commas" />
      </Panel>
      <Panel title="Receipts">
        <Select label="A receipt is applied first to" value={draft.allocationOrder} options={[{ value: 'oldest-due', label: 'The oldest due amount' }, { value: 'schedule', label: 'The payment schedule order' }]} onChange={value => set({ allocationOrder: value === 'schedule' ? 'schedule' : 'oldest-due' })} />
      </Panel>
      <Panel title="Payment rows" actions={<Button size="sm" onClick={() => set({ rows: [...draft.rows, { key: '', track: '', needsCertification: false }] })}>Add row</Button>}>
        <p className="hr-muted">Match a cost sheet row key (for example m1) to an agreement track, and say whether its demand waits for the milestone to be certified.</p>
        {draft.rows.length === 0 && <p className="hr-muted">No rows set. Every payment row then has no track and is demanded without certification.</p>}
        {draft.rows.map((row, index) => (
          <div className="cset-row" key={index}>
            <TextField label="Row key" value={row.key} maxLength={80} onChange={value => setRow(index, { key: value })} />
            <Select label="Agreement track" value={row.track} options={TRACKS} onChange={value => setRow(index, { track: value })} />
            <Toggle label="Needs milestone certification" checked={row.needsCertification} onChange={value => setRow(index, { needsCertification: value })} />
            <Button size="sm" onClick={() => set({ rows: draft.rows.filter((_, at) => at !== index) })}>Remove row</Button>
          </div>
        ))}
      </Panel>
    </SectionFrame>
  )
}
