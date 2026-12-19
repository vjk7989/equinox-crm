import { useEffect, useMemo, useState } from 'react'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { logAudit } from '../../auth/activityLog'
import { db } from '../../firebase'
import { useCrmSettings } from '../../crm/crmSettings'
import { dryRun, headerKey, leadsToImport, mapColumns, mergeMapping, parseCsv, skippedCsv, targetsFor, MAX_IMPORT_ROWS, type ColumnMapping } from '../../crm/leadImport'
import { useSubmit } from '../../crm/useSubmit'

type Row = Record<string, unknown>
export type LeadImportProps = {
  leads: { name?: unknown; phone?: unknown; altPhone?: unknown; email?: unknown }[]
  staff: { email: string; name: string }[]
  importer: { email: string; name: string }
  defaultStatus: string
  newId: () => string
  onImport: (rows: Row[]) => void
  notify: (message: string) => void
}

const MAPPING_DOC = ['shared_documents', 'lead_import'] as const
const MAX_PREVIEW = 50

// Admin-only. Upload, map columns, read the dry-run report, then import; nothing is written before that last click.
export function LeadImportPanel({ leads, staff, importer, defaultStatus, newId, onImport, notify }: LeadImportProps) {
  const { lists, forms, validation, fields } = useCrmSettings()
  const [rows, setRows] = useState<string[][] | null>(null)
  const [fileName, setFileName] = useState('')
  const [saved, setSaved] = useState<ColumnMapping>({})
  const [mapping, setMapping] = useState<ColumnMapping>({})
  const [checked, setChecked] = useState(false)
  const [done, setDone] = useState('')
  const save = useSubmit()
  const targets = useMemo(() => targetsFor(fields), [fields])
  useEffect(() => { void getDoc(doc(db, ...MAPPING_DOC)).then(snapshot => { const value = snapshot.data()?.mapping; if (value && typeof value === 'object') setSaved(value as ColumnMapping) }).catch(() => undefined) }, [])
  const report = useMemo(() => (rows && checked
    ? dryRun(rows, mapping, { lists, forms, phoneLength: validation.phoneLength, customDefs: fields, role: 'admin', staff, existing: leads, importer, defaultStatus, now: new Date(), newId })
    : null), [rows, checked, mapping, lists, forms, validation.phoneLength, fields, staff, leads, importer, defaultStatus, newId])
  const choose = async (file: File | undefined) => {
    if (!file) return
    const parsed = parseCsv(await file.text())
    setDone(''); setChecked(false); setFileName(file.name)
    if (parsed.length < 2) { setRows(null); return notify('The file has no data rows') }
    setRows(parsed)
    setMapping(mapColumns(parsed[0], targets, saved))
  }
  const commit = () => {
    if (!report) return
    const leadRows = leadsToImport(report)
    void save.submit(async () => {
      if (rows) await setDoc(doc(db, ...MAPPING_DOC), { mapping: mergeMapping(saved, mapping), updatedAt: Date.now() })
      setSaved(mergeMapping(saved, mapping))
      onImport(leadRows)
      logAudit('bulk_update', `lead import ${leadRows.length} new, ${report.counts.duplicate} duplicates, ${report.counts.invalid} invalid`)
      setDone(`Imported ${leadRows.length} leads. ${report.counts.duplicate + report.counts.invalid} rows were skipped.`)
      setRows(null); setChecked(false)
    })
  }
  const download = () => {
    if (!report) return
    const url = URL.createObjectURL(new Blob(['\uFEFF' + skippedCsv(report)], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url; link.download = 'lead-import-skipped.csv'; link.click()
    URL.revokeObjectURL(url)
  }
  const headers = rows?.[0] ?? []
  return (
    <section className="panel">
      <div className="ph"><h3>Lead import</h3></div>
      <p className="hr-muted">Upload a CSV of walk-ins or old leads. Duplicates (same phone last 10 digits, or same email) are skipped, nothing is overwritten, and nothing is deleted. Up to {MAX_IMPORT_ROWS} rows per file.</p>
      <input type="file" accept=".csv,text/csv" aria-label="CSV file" onChange={event => { void choose(event.target.files?.[0]); event.target.value = '' }} />
      {done && <p role="status">{done}</p>}
      {rows && <>
        <h4>Match columns{fileName ? ` of ${fileName}` : ''}</h4>
        {headers.map(header => (
          <label key={header} className="in"><span>{header}</span>
            <select value={mapping[headerKey(header)] ?? ''} onChange={event => { setChecked(false); setMapping(current => ({ ...current, [headerKey(header)]: event.target.value })) }}>
              <option value="">Skip this column</option>
              {targets.map(target => <option key={target.key} value={target.key}>{target.label}</option>)}
            </select>
          </label>
        ))}
        <div className="acts"><button className="btn" onClick={() => setChecked(true)}>Check file (dry run)</button></div>
      </>}
      {report && <>
        <p><strong>{report.counts.new}</strong> new · <strong>{report.counts.duplicate}</strong> duplicates · <strong>{report.counts.invalid}</strong> invalid{report.tooMany ? ` · only the first ${MAX_IMPORT_ROWS} rows were checked` : ''}</p>
        {report.duplicateColumns && <p className="muted">These columns appear more than once, the first non-empty value is used: {report.duplicateColumns.join(', ')}</p>}
        {report.results.some(item => item.status !== 'new') && <ul className="neg-list">
          {report.results.filter(item => item.status !== 'new').slice(0, MAX_PREVIEW).map(item => <li key={item.line}>Line {item.line}: {item.status}, {item.reason}</li>)}
        </ul>}
        <div className="acts">
          <button className="btn pri" disabled={save.busy || !report.counts.new} onClick={commit}>{save.busy ? 'Importing…' : `Import ${report.counts.new} leads`}</button>
          {report.counts.new + report.counts.duplicate + report.counts.invalid > report.counts.new && <button className="btn" onClick={download}>Download skipped rows</button>}
        </div>
        {save.error && <em className="err">{save.error}</em>}
      </>}
    </section>
  )
}
