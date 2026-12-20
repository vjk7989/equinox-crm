import { useRef, useState } from 'react'
import { Chip } from '../ui'
import { Dialog } from '../ui/Dialog'
import { logAudit } from '../auth/activityLog'
import { applyKit, KIT_UPDATE_HELP, parseKit, planKit, SAMPLE_KIT_CSV, skipSubmit, type KitPlanRow } from '../crm/templateKit'
import type { Template, TemplatesDoc } from '../crm/templates'
import { friendlyWaError } from '../crm/waTemplatesClient'

type Props = {
  templates: Template[]
  updatedBy: string
  statusOf: (template: Template) => string
  onImport: (mutation: (doc: TemplatesDoc) => TemplatesDoc) => void
  submit: (template: Template) => Promise<string>
  onClose: () => void
}

const ACTION_COLOR: Record<KitPlanRow['action'], string> = { new: 'green', update: 'blue', invalid: 'red' }

export function TemplateKitDialog({ templates, updatedBy, statusOf, onImport, submit, onClose }: Props) {
  const [plan, setPlan] = useState<KitPlanRow[] | null>(null)
  const [fileError, setFileError] = useState('')
  const [imported, setImported] = useState<string[]>([])
  const [results, setResults] = useState<Record<string, string>>({})
  const [running, setRunning] = useState(false)
  const stop = useRef(false)

  const read = async (file: File) => {
    setFileError('')
    const kind = /\.json$/i.test(file.name) ? 'json' : 'csv'
    const { valid, invalid } = parseKit(await file.text(), kind)
    const fileProblem = invalid.find(item => item.row === 0)
    if (fileProblem) return setFileError(fileProblem.errors[0])
    const planned = planKit(valid, templates)
    const parseRejected: KitPlanRow[] = invalid.map(item => ({ row: item.row, action: 'invalid', errors: item.errors, notes: [], id: '', input: { name: `Row ${item.row}`, channel: 'whatsapp', subject: '', body: '', api: { enabled: false, name: '', language: 'en', category: 'Utility' }, triggers: [] }, template: { channel: 'whatsapp', name: `Row ${item.row}`, category: 'utility', language: 'en', subject: '', body: '', headerType: 'none', headerText: '', headerMediaUrl: '', footer: '', buttons: [], samples: [], triggers: [], unset: [], numbered: false } }))
    setPlan([...planned, ...parseRejected].sort((a, b) => a.row - b.row))
  }
  const counts = (plan ?? []).reduce((sum, item) => ({ ...sum, [item.action]: sum[item.action] + 1 }), { new: 0, update: 0, invalid: 0 })
  const confirm = () => {
    if (!plan) return
    const rows = plan.filter(item => item.action !== 'invalid')
    onImport(doc => applyKit(doc, plan, updatedBy))
    logAudit('bulk_update', `template kit import ${counts.new} new, ${counts.update} updated, ${counts.invalid} invalid`)
    setImported(rows.filter(item => item.input.channel === 'whatsapp').map(item => item.input.name.toLowerCase()))
    setPlan(null)
  }
  const sample = () => {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([SAMPLE_KIT_CSV], { type: 'text/csv' }))
    link.download = 'templates-kit-sample.csv'
    link.click()
    URL.revokeObjectURL(link.href)
  }
  const toSubmit = templates.filter(item => item.channel === 'whatsapp' && imported.includes(item.name.toLowerCase()))
  const run = async () => {
    stop.current = false
    setRunning(true)
    for (const item of toSubmit) {
      if (stop.current) break
      const status = statusOf(item)
      if (!item.api?.name) { setResults(prev => ({ ...prev, [item.id]: 'No API name' })); continue }
      if (skipSubmit(status)) { setResults(prev => ({ ...prev, [item.id]: `Skipped (${status.toLowerCase()})` })); continue }
      setResults(prev => ({ ...prev, [item.id]: 'Submitting…' }))
      try { const done = await submit(item); setResults(prev => ({ ...prev, [item.id]: `Submitted (${done.toLowerCase()})` })) } catch (error) { setResults(prev => ({ ...prev, [item.id]: friendlyWaError(error) })) }
    }
    setRunning(false)
  }

  return (
    <Dialog title="Import templates kit" size="wide" onClose={onClose} busy={running} footer={() => <>
      <button className="btn" disabled={running} onClick={onClose}>Close</button>
      {plan && <button className="btn pri" disabled={counts.new + counts.update === 0} onClick={confirm}>Import {counts.new + counts.update} {counts.new + counts.update === 1 ? 'template' : 'templates'}</button>}
      {!plan && imported.length > 0 && (running ? <button className="btn" onClick={() => { stop.current = true }}>Stop</button> : <button className="btn pri" disabled={toSubmit.length === 0} onClick={() => void run()}>Submit {toSubmit.length} to Meta</button>)}
    </>}>
      {!plan && imported.length === 0 && <>
        <p className="muted">Upload a CSV or JSON kit. You will see what changes before anything is saved.</p>
        <p className="muted">{KIT_UPDATE_HELP}</p>
        <div className="row"><input type="file" aria-label="Kit file" accept=".csv,.json,text/csv,application/json" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void read(file) }} /><button className="btn" type="button" onClick={sample}>Download sample CSV</button></div>
        {fileError && <em className="err" role="alert">{fileError}</em>}
      </>}
      {plan && <>
        <p><b>{counts.new}</b> new, <b>{counts.update}</b> updated, <b>{counts.invalid}</b> with problems (skipped).</p>
        <div className="scroll"><table className="tbl small"><thead><tr><th>Row</th><th>Name</th><th>Channel</th><th>Result</th><th>Details</th></tr></thead><tbody>
          {plan.map(item => <tr key={item.row}><td>{item.row}</td><td className="mono">{item.input.name}</td><td>{item.template.channel}</td><td><Chip v={item.action === 'new' ? 'New' : item.action === 'update' ? 'Update' : 'Invalid'} color={ACTION_COLOR[item.action]} /></td><td>{[...item.errors, ...item.notes].join('; ')}</td></tr>)}
        </tbody></table></div>
      </>}
      {!plan && imported.length > 0 && <>
        <p>Imported. Submit the WhatsApp templates to Meta one at a time. Templates Meta already approved or is reviewing are skipped.</p>
        <div className="scroll"><table className="tbl small"><thead><tr><th>Template</th><th>Meta status</th><th>This run</th></tr></thead><tbody>
          {toSubmit.map(item => <tr key={item.id}><td className="mono">{item.api?.name || item.name}</td><td>{statusOf(item) || 'Not submitted'}</td><td>{results[item.id] ?? ''}</td></tr>)}
        </tbody></table></div>
      </>}
    </Dialog>
  )
}
