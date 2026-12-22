import { useEffect, useState } from 'react'
import { collection, doc, limit, onSnapshot, orderBy, query } from 'firebase/firestore'
import { DEFAULT_SECURITY, securitySettings, type SecuritySettings } from '../../../functions/src/security/securitySettingsLib'
import { EXPORT_DATASETS, REPORT_DATASETS } from '../../crm/crmSettings'
import { fmtStamp } from '../../data/util'
import { db } from '../../firebase'
import { Banner } from '../../ui/Banner'
import { Button } from '../../ui/Button'
import { DataListView, type DataColumn } from '../../ui/DataList'
import { SectionFrame, useDraft, type SectionProps } from './section'

const PAGE = 50
const DOC_LABELS: Record<string, string> = { crm_settings: 'CRM settings', access: 'Users and roles', rates: 'Rates', lead_settings: 'Statuses & stages', templates: 'Templates', hr_settings: 'HR settings' }
const NUMBERS = { idleMinutes: 'Sign out after idle minutes (1-1440)', maxHours: 'Longest session in hours (1-168)', exportPerHour: 'Exports per person per hour (0-1000, 0 blocks all but admin)', exportAlertRows: 'Alert admins above this many rows (0-1000000)' } as const

// A dataset with no entry is open to every role, so ticking every role removes the entry and later custom roles stay included.
export function setExportRole(exportRoles: SecuritySettings['exportRoles'], dataset: string, role: string, on: boolean, all: string[]): SecuritySettings['exportRoles'] {
  const current = exportRoles[dataset] ?? all
  const chosen = on ? [...current.filter(id => id !== role), role] : current.filter(id => id !== role)
  const { [dataset]: _, ...rest } = exportRoles
  return all.every(id => chosen.includes(id)) ? rest : { ...rest, [dataset]: chosen }
}

export function securityErrors(draft: SecuritySettings): string[] {
  const kept = securitySettings(draft)
  return (Object.keys(NUMBERS) as (keyof typeof NUMBERS)[]).filter(key => kept[key] !== draft[key]).map(key => `Enter a whole number: ${NUMBERS[key]}`)
}

function RoleChecks({ label, roles, chosen, disabled, onToggle }: { label: string; roles: SectionProps['roles']; chosen: string[]; disabled?: boolean; onToggle: (id: string, on: boolean) => void }) {
  return (
    <div className="hr-checks" role="group" aria-label={label}>
      {roles.map(role => <label key={role.id} className="hr-check"><input type="checkbox" checked={chosen.includes(role.id)} disabled={disabled} onChange={event => onToggle(role.id, event.target.checked)} />{role.label}</label>)}
    </div>
  )
}

type AuditRow = { id: string; at: string; by: string; doc: string; path: string; before: string | null; after: string | null; skipped?: number }

const value = (text: string | null) => (text === null ? '—' : text.length <= 80 ? text : <details><summary>{text.slice(0, 80)}…</summary>{text}</details>)
const COLUMNS: DataColumn<AuditRow>[] = [
  { key: 'at', header: 'When', render: row => fmtStamp(row.at) },
  { key: 'by', header: 'Who', render: row => row.by },
  { key: 'path', header: 'What', render: row => `${DOC_LABELS[row.doc] ?? row.doc}: ${row.skipped ? `${row.skipped} more changes not recorded` : row.path}` },
  { key: 'before', header: 'Before', render: row => value(row.before) },
  { key: 'after', header: 'After', render: row => value(row.after) },
]

function RecentChanges() {
  const [count, setCount] = useState(PAGE)
  const [attempt, setAttempt] = useState(0)
  const [rows, setRows] = useState<AuditRow[] | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
    return onSnapshot(query(collection(db, 'settings_audit'), orderBy('at', 'desc'), limit(count)), snapshot => setRows(snapshot.docs.map(item => ({ ...item.data(), id: item.id }) as AuditRow)), () => setFailed(true))
  }, [count, attempt])
  return (
    <div>
      <h3>Recent settings changes</h3>
      <DataListView label="Recent settings changes" rows={rows ?? []} columns={COLUMNS} rowKey={row => row.id} loading={rows === null}
        error={failed ? { message: 'Could not load the changes.', onRetry: () => setAttempt(attempt + 1) } : undefined}
        empty={{ message: 'No changes recorded yet.' }}
        footer={rows && rows.length >= count ? <Button size="sm" onClick={() => setCount(count + PAGE)}>Load more</Button> : null} />
    </div>
  )
}

// The rules refuse team-only roles until the backfill has written its marker; loading and read errors count as not written.
function useTeamScopeReady() {
  const [ready, setReady] = useState(false)
  useEffect(() => onSnapshot(doc(db, 'migrations', 'm20-visible-to'), snapshot => setReady(snapshot.exists()), () => setReady(false)), [])
  return ready
}

function SecurityForm({ settings, save, notify, roles }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.security)
  const teamScopeReady = useTeamScopeReady()
  // Admin is left out: none of these lists restricts it. GRE desk accounts cannot export or open these screens.
  const listed = roles.filter(role => role.id !== 'admin' && role.id !== 'gre-desk')
  const all = listed.map(role => role.id)
  const toggle = (chosen: string[], id: string, on: boolean) => (on ? [...chosen, id] : chosen.filter(item => item !== id))
  const number = (key: keyof typeof NUMBERS) => (
    <label><span>{NUMBERS[key]}</span>
      <input type="number" value={Number.isNaN(draft[key]) ? '' : draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value === '' ? NaN : Number(event.target.value) })} />
    </label>
  )
  // The desk reads phones too, so it can be masked; its other access is fixed.
  const maskable = roles.filter(role => role.id !== 'admin')
  const roleList = (key: 'maskedRoles' | 'teamOnlyRoles', label: string, disabled?: boolean) => <RoleChecks label={label} roles={key === 'maskedRoles' ? maskable : listed} chosen={draft[key]} disabled={disabled} onToggle={(id, on) => setDraft({ ...draft, [key]: toggle(draft[key], id, on) })} />
  const pages = (key: keyof SecuritySettings['settingsRoles'], label: string) => <RoleChecks label={label} roles={listed} chosen={draft.settingsRoles[key]} onToggle={(id, on) => setDraft({ ...draft, settingsRoles: { ...draft.settingsRoles, [key]: toggle(draft.settingsRoles[key], id, on) } })} />
  const commit = () => {
    save(current => ({ ...current, security: securitySettings(draft) }))
    notify('Saved')
  }
  return (
    <SectionFrame title="Security" hint="Sign-out, exports, phone numbers and who sees what." dirty={dirty} errors={securityErrors(draft)} onSave={commit} onReset={() => setDraft(DEFAULT_SECURITY)}>
      <div>
        <h3>Automatic sign-out</h3>
        <p className="hr-muted">Applies to everyone, admins included.</p>
        <div className="cset-grid">{number('idleMinutes')}{number('maxHours')}</div>
        <label className="hr-check"><input type="checkbox" checked={draft.deskTimeout} onChange={event => setDraft({ ...draft, deskTimeout: event.target.checked })} />Also sign out the GRE desk</label>
      </div>
      <div>
        <h3>CSV exports</h3>
        <p className="hr-muted">Untick a role to stop it exporting that data. Ticking a role does not open a screen it cannot see. Deals and payments are exported by admins only. Admins can always export.</p>
        {[...EXPORT_DATASETS, ...REPORT_DATASETS].filter(dataset => !dataset.adminOnly).map(dataset => (
          <div key={dataset.id}>
            <strong>{dataset.label}</strong>
            <RoleChecks label={`${dataset.label} export`} roles={listed} chosen={draft.exportRoles[dataset.id] ?? all} onToggle={(id, on) => setDraft({ ...draft, exportRoles: setExportRole(draft.exportRoles, dataset.id, id, on, all) })} />
          </div>
        ))}
        <div className="cset-grid">{number('exportPerHour')}{number('exportAlertRows')}</div>
      </div>
      <div>
        <h3>Hide phone numbers</h3>
        <p className="hr-muted">Hides numbers on screen and in exports for the ticked roles. It is not a data block for staff. Nobody is hidden by default. Admins always see numbers.</p>
        {roleList('maskedRoles', 'Hide phone numbers')}
      </div>
      <div>
        <h3>Team-only records</h3>
        <p className="hr-muted">Ticked roles see only their own records and their team’s, so a team lead sees the people who report to them. Admins always see every record.</p>
        {!teamScopeReady && <Banner tone="info">Existing records need to be prepared first. Ask your developer to run the preparation step.</Banner>}
        {roleList('teamOnlyRoles', 'Team-only records', !teamScopeReady)}
      </div>
      <div>
        <h3>Who may edit templates</h3>
        <p className="hr-muted">Admins can always edit templates and lead statuses.</p>
        {pages('templates', 'Edit templates')}
        <h3>Who may edit lead statuses</h3>
        {pages('leadStatuses', 'Edit lead statuses')}
      </div>
      <RecentChanges />
    </SectionFrame>
  )
}

export function SecuritySection(props: SectionProps) {
  return props.isAdmin ? <SecurityForm {...props} /> : <p className="hr-muted">Only an admin can change security settings.</p>
}
