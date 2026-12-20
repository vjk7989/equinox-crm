import { useEffect, useState } from 'react'
import { collection, limit, onSnapshot, orderBy, query, where, type Query } from 'firebase/firestore'
import { db } from '../firebase'
import { activeItems } from '../../functions/src/crm/listsLib'
import { FIELD_TARGETS, sanitizeMeta, type FieldTarget } from '../../functions/src/metaSettings'
import { useCrmSettings, type CrmSettings } from '../crm/crmSettings'
import { backfillPage, friendlyMetaError, listForms, retryLead, runBackfill, subscribePage, type BackfillCounts, type MetaForm } from '../crm/metaClient'
import { TEST_LEAD_CONFIRM, sendTestLead, testLeadOutcome, archiveForm, buildCreateRequest, buildEditRequest, createForm, draftFromForm, duplicateForm, initialDraft, type FormDraft } from '../crm/metaFormsClient'
import { fmtStamp } from '../data/util'
import { Pill, Tabs } from '../hr/hrUi'
import { EmptyState } from '../ui/EmptyState'
import { SkeletonRows } from '../ui/Skeleton'
import { useDraft } from './crmSettings/section'
import { MetaFormBuilder } from './MetaFormBuilder'
import { ConfirmDialog } from '../ui/Dialog'

type MetaProps = { save: (change: (current: CrmSettings) => CrmSettings) => void; notify: (message: string) => void }
type MetaLead = { id: string; status: string; formId?: string; adName?: string; campaignName?: string; platform?: string; leadId?: string; error?: string; at?: string }
type TabId = 'forms' | 'leads' | 'failed' | 'backfill'

const TABS: { id: TabId; label: string }[] = [{ id: 'forms', label: 'Forms' }, { id: 'leads', label: 'Leads' }, { id: 'failed', label: 'Failed' }, { id: 'backfill', label: 'Backfill' }]
const TARGET_LABELS: Record<FieldTarget, string> = { name: 'Name', phone: 'Phone', email: 'Email', city: 'City', note: 'Note', waOptIn: 'WhatsApp opt-in' }
const TONE: Record<string, 'good' | 'warn' | 'bad' | 'mute'> = { created: 'good', duplicate: 'mute', paused: 'warn', fetch_failed: 'bad' }

function useMetaLeads(source: () => Query) {
  const [state, setState] = useState<{ rows: MetaLead[]; loading: boolean; failed: boolean }>({ rows: [], loading: true, failed: false })
  useEffect(() => onSnapshot(source(), snap => setState({ rows: snap.docs.map(item => ({ id: item.id, ...item.data() }) as MetaLead), loading: false, failed: false }), () => setState({ rows: [], loading: false, failed: true })), []) // eslint-disable-line react-hooks/exhaustive-deps
  return state
}

function Feedback({ loading, failed, empty, text }: { loading: boolean; failed: boolean; empty: boolean; text: string }) {
  if (loading) return <SkeletonRows rows={4} label="Loading Meta leads" />
  if (failed) return <div className="note">Could not load Meta leads. Check the connection and your access, then try again.</div>
  return empty ? <EmptyState message={text} /> : null
}

function FormsTab({ save, notify }: MetaProps) {
  const settings = useCrmSettings()
  const { draft, setDraft, dirty } = useDraft(settings.meta)
  const projects = activeItems(settings.lists.projects)
  const [forms, setForms] = useState<MetaForm[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = () => {
    setBusy(true)
    setError('')
    listForms().then(setForms).catch(failure => setError(friendlyMetaError(failure))).finally(() => setBusy(false))
  }
  useEffect(load, [])
  const connect = () => {
    setBusy(true)
    subscribePage().then(() => notify('Page connected to the CRM')).catch(failure => setError(friendlyMetaError(failure))).finally(() => setBusy(false))
  }
  const setProject = (formId: string, project: string) => setDraft({ ...draft, formProjects: Object.fromEntries(Object.entries({ ...draft.formProjects, [formId]: project }).filter(([, value]) => value)) })
  const setTarget = (key: string, target: string) => setDraft({ ...draft, fieldMap: Object.fromEntries(Object.entries({ ...draft.fieldMap, [key.toLowerCase()]: target as FieldTarget }).filter(([, value]) => value)) })
  const commit = () => { save(current => ({ ...current, meta: sanitizeMeta(draft) })); notify('Saved') }
  const formDefaults = settings.metaManage.forms
  const [builder, setBuilder] = useState<{ form: MetaForm | null; initial: FormDraft } | null>(null)
  const [builderError, setBuilderError] = useState('')
  const done = (message: string) => { notify(message); setBuilder(null); load() }
  const submitBuilder = (next: FormDraft) => {
    if (!builder) return
    setBusy(true)
    setBuilderError('')
    const { form } = builder
    const work = form
      ? (({ name, changes }) => duplicateForm(form.id, { name, changes, archiveOriginal: true }).then(result => done(result.archived ? 'Form updated. The old form is archived.' : `Form copied, but the old one was not archived: ${result.archiveError ?? 'try archiving it'}`)))(buildEditRequest(next, builder.initial))
      : createForm(buildCreateRequest(next)).then(() => done('Form created'))
    work.catch(failure => setBuilderError(friendlyMetaError(failure))).finally(() => setBusy(false))
  }
  const copy = (form: MetaForm) => {
    setBusy(true)
    duplicateForm(form.id).then(() => { notify('Form duplicated'); load() }).catch(failure => setError(friendlyMetaError(failure))).finally(() => setBusy(false))
  }
  const [ask, setAsk] = useState<{ kind: 'test' | 'archive'; form: MetaForm } | null>(null)
  const testLead = (form: MetaForm) => {
    setBusy(true)
    sendTestLead(form.id).then(result => notify(testLeadOutcome(result))).catch(failure => setError(friendlyMetaError(failure))).finally(() => setBusy(false))
  }
  const archive = (form: MetaForm) => {
    setBusy(true)
    archiveForm(form.id).then(() => { notify('Form archived'); load() }).catch(failure => setError(friendlyMetaError(failure))).finally(() => setBusy(false))
  }
  const openBuilder = (form: MetaForm | null) => { setBuilderError(''); setBuilder({ form, initial: form ? draftFromForm(form, formDefaults) : initialDraft(formDefaults) }) }
  return (
    <div className="panel">
      <div className="ph"><h3>Lead forms</h3>
        <div className="acts">
          <button className="btn" onClick={load} disabled={busy}>Refresh forms</button>
          <button className="btn" onClick={connect} disabled={busy}>Connect Page to CRM</button>
          <button className="btn" onClick={() => openBuilder(null)} disabled={busy}>New lead form</button>
          <button className="btn pri" onClick={commit} disabled={!dirty}>Save</button>
        </div>
      </div>
      <p className="hr-muted">Pick a project per form and say where each question goes. Question mapping is shared by all forms; unmapped answers are added to the lead note.</p>
      <p className="hr-muted">Meta forms can't be changed after creation. Edit makes a copy with your changes and archives the old form. Leads keep flowing from both until the old one is archived.</p>
      {error && <div className="note">{error}</div>}
      {busy && !forms && <SkeletonRows rows={4} label="Loading forms" />}
      {forms && !forms.length && !error && <EmptyState message="No lead forms found on the connected Page." />}
      {forms?.map(form => (
        <div key={form.id} className="cset-grid" style={{ borderTop: '1px solid var(--line, #ddd)', padding: '8px 0' }}>
          <div><b>{form.name}</b> <Pill tone={form.status === 'ACTIVE' ? 'good' : 'mute'}>{form.status || 'unknown'}</Pill><br /><small className="hr-muted">{form.id}</small>
            <div className="acts">
              <button className="btn" disabled={busy} aria-label={`Duplicate ${form.name}`} onClick={() => copy(form)}>Duplicate</button>
              <button className="btn" disabled={busy} aria-label={`Edit ${form.name}`} onClick={() => openBuilder(form)}>Edit</button>
              {form.status === 'ACTIVE' && <button className="btn" disabled={busy} aria-label={`Send test lead to ${form.name}`} onClick={() => setAsk({ kind: 'test', form })}>Send test lead</button>}
              <button className="btn" disabled={busy || form.status === 'ARCHIVED'} aria-label={`Archive ${form.name}`} onClick={() => setAsk({ kind: 'archive', form })}>Archive</button>
            </div>
          </div>
          <label>Project
            <select value={draft.formProjects[form.id] ?? ''} onChange={event => setProject(form.id, event.target.value)}>
              <option value="">Default ({draft.defaultProject})</option>
              {projects.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
          </label>
          {form.questions.map(question => (
            <label key={question.key}>{question.label || question.key}
              <select aria-label={`Map ${question.key}`} value={draft.fieldMap[question.key.toLowerCase()] ?? ''} onChange={event => setTarget(question.key, event.target.value)}>
                <option value="">Automatic / note</option>
                {FIELD_TARGETS.map(target => <option key={target} value={target}>{TARGET_LABELS[target]}</option>)}
              </select>
            </label>
          ))}
        </div>
      ))}
      {ask && (
        <ConfirmDialog
          title={ask.kind === 'test' ? 'Send a test lead?' : 'Archive this form?'}
          body={<p>{ask.kind === 'test' ? TEST_LEAD_CONFIRM : `Archive "${ask.form.name}"? Ads using it stop collecting leads.`}</p>}
          confirmLabel={ask.kind === 'test' ? 'Send test lead' : 'Archive form'}
          destructive={ask.kind === 'archive'}
          onConfirm={() => { const { kind, form } = ask; setAsk(null); if (kind === 'test') testLead(form); else archive(form) }}
          onCancel={() => setAsk(null)}
        />
      )}
      {builder && <MetaFormBuilder title={builder.form ? `Edit "${builder.form.name}"` : 'New lead form'} initial={builder.initial} defaults={formDefaults} editing={!!builder.form} busy={busy} error={builderError} onSubmit={submitBuilder} onClose={() => setBuilder(null)} />}
    </div>
  )
}

function LeadsTable({ rows, retry }: { rows: MetaLead[]; retry?: (leadgenId: string) => void }) {
  return (
    <div className="scroll"><table className="tbl small">
      <thead><tr><th>Time</th><th>Status</th><th>Form</th><th>Campaign / ad</th>{retry ? <th>Error</th> : <th>Lead</th>}{retry && <th />}</tr></thead>
      <tbody>{rows.map(row => (
        <tr key={row.id}>
          <td>{row.at ? fmtStamp(row.at) : '—'}</td>
          <td><Pill tone={TONE[row.status] ?? 'mute'}>{row.status}</Pill></td>
          <td>{row.formId || '—'}</td>
          <td>{[row.campaignName, row.adName].filter(Boolean).join(' / ') || '—'}</td>
          {retry ? <td>{row.error || '—'}</td> : <td>{row.leadId ? <a href={`#/leads/${encodeURIComponent(row.leadId)}`}>{row.leadId}</a> : '—'}</td>}
          {retry && <td><button className="btn" onClick={() => retry(row.id)}>Retry</button></td>}
        </tr>
      ))}</tbody>
    </table></div>
  )
}

function LeadsTab() {
  const { rows, loading, failed } = useMetaLeads(() => query(collection(db, 'meta_leads'), orderBy('at', 'desc'), limit(100)))
  return (
    <div className="panel"><div className="ph"><h3>Meta leads</h3><small className="hr-muted">Newest 100</small></div>
      <Feedback loading={loading} failed={failed} empty={!rows.length} text="No Meta leads yet." />
      {rows.length > 0 && <LeadsTable rows={rows} />}
    </div>
  )
}

function FailedTab({ notify }: Pick<MetaProps, 'notify'>) {
  const { rows, loading, failed } = useMetaLeads(() => query(collection(db, 'meta_leads'), where('status', '==', 'fetch_failed'), limit(100)))
  const sorted = [...rows].sort((a, b) => String(b.at ?? '').localeCompare(String(a.at ?? '')))
  const retry = (leadgenId: string) => retryLead(leadgenId).then(outcome => notify(`Retry: ${outcome}`)).catch(failure => notify(friendlyMetaError(failure)))
  return (
    <div className="panel"><div className="ph"><h3>Failed fetches</h3></div>
      <Feedback loading={loading} failed={failed} empty={!rows.length} text="Nothing failed. Every lead was fetched." />
      {rows.length > 0 && <LeadsTable rows={sorted} retry={retry} />}
    </div>
  )
}

function BackfillTab({ notify }: Pick<MetaProps, 'notify'>) {
  const [forms, setForms] = useState<MetaForm[]>([])
  const [formId, setFormId] = useState('')
  const [since, setSince] = useState('')
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ totals: BackfillCounts; pages: number; dryRun: boolean; done: boolean } | null>(null)
  const [previewed, setPreviewed] = useState('')
  useEffect(() => { listForms().then(setForms).catch(failure => setError(friendlyMetaError(failure))) }, [])
  const key = `${formId}|${since}`
  const run = async (dryRun: boolean) => {
    setRunning(true)
    setError('')
    setPreviewed('')
    setProgress({ totals: { created: 0, duplicate: 0, skipped: 0, failed: 0, seen: 0 }, pages: 0, dryRun, done: false })
    try {
      const totals = await runBackfill(cursor => backfillPage(formId, since, dryRun, cursor), (current, pages) => setProgress({ totals: current, pages, dryRun, done: false }))
      setProgress({ totals, pages: 0, dryRun, done: true })
      if (dryRun) setPreviewed(key)
      else {
        setPreviewed('')
        notify(`Backfill done: ${totals.created} created`)
      }
    } catch (failure) {
      setError(friendlyMetaError(failure))
      setProgress(null)
    } finally {
      setRunning(false)
    }
  }
  const ready = Boolean(formId && /^\d{4}-\d{2}-\d{2}$/.test(since)) && !running
  return (
    <div className="panel"><div className="ph"><h3>Backfill</h3></div>
      <p className="hr-muted">Pull older leads from a form. Run a dry run first to see the counts, then apply.</p>
      <div className="cset-grid">
        <label>Form
          <select value={formId} onChange={event => { setFormId(event.target.value); setProgress(null); setPreviewed('') }}>
            <option value="">Choose</option>
            {forms.map(form => <option key={form.id} value={form.id}>{form.name || form.id}</option>)}
          </select>
        </label>
        <label>Since<input type="date" value={since} onChange={event => { setSince(event.target.value); setProgress(null); setPreviewed('') }} /></label>
        <button className="btn" disabled={!ready} onClick={() => void run(true)}>Dry run</button>
        <button className="btn pri" disabled={!ready || previewed !== key} onClick={() => void run(false)}>Apply</button>
      </div>
      {error && <div className="note">{error}</div>}
      {progress && (
        <p role="status">
          {progress.dryRun ? 'Dry run' : 'Apply'}{progress.done ? ' finished' : ` running, page ${progress.pages}…`}:{' '}
          {progress.totals.seen} seen, {progress.totals.created} {progress.dryRun ? 'would be created' : 'created'}, {progress.totals.duplicate} duplicate, {progress.totals.skipped} skipped, {progress.totals.failed} failed
        </p>
      )}
    </div>
  )
}

export function Meta({ save, notify }: MetaProps) {
  const [tab, setTab] = useState<TabId>('forms')
  return (
    <div className="pad">
      <Tabs tabs={TABS} active={tab} onChange={setTab} label="Meta sections" />
      {tab === 'forms' && <FormsTab save={save} notify={notify} />}
      {tab === 'leads' && <LeadsTab />}
      {tab === 'failed' && <FailedTab notify={notify} />}
      {tab === 'backfill' && <BackfillTab notify={notify} />}
    </div>
  )
}
