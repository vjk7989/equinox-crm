import { useState } from 'react'
import { fmtDate } from '../data/util'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { conCall, useDraft, type Inspection, type SiteData } from './conClient'
import { villaName } from './Snags'
import { contractorsOf, Select, SendError, Unsent, useMask, useSend } from './siteUi'

type Props = { site: SiteData; projectId: string; email: string; refresh: () => void }
type Answer = { result: '' | 'pass' | 'fail' | 'na'; note: string }
const ANSWERS = [['pass', 'Pass'], ['fail', 'Fail'], ['na', 'Does not apply']] as const

export function Inspections(props: Props) {
  const { site } = props
  const mask = useMask()
  return (<>
    {site.canManage && <InspectionForm key={props.projectId} {...props} />}
    <Panel title="Done inspections">
      {!site.inspections?.length && <p className="muted">None yet.</p>}
      {site.inspections?.map((row: Inspection) => <details key={row.id}>
        <summary>{fmtDate(row.date)} · {villaName(site, row.unitId)} · {mask(row.checklist)} <Badge tone={row.passed ? 'good' : 'bad'}>{row.passed ? 'Passed' : 'Failed'}</Badge></summary>
        {row.results.map(result => <p key={result.pointId}>{result.label}: {ANSWERS.find(([id]) => id === result.result)?.[1]} <small className="muted">{mask(result.note)}</small></p>)}
        <p className="muted">{mask(row.note)} · {row.by}</p>
      </details>)}
    </Panel>
  </>)
}

function InspectionForm({ site, projectId, email, refresh }: Props) {
  const draft = useDraft(`${email}|inspection|${projectId}`, { unitId: '', checklistId: '', contractorId: '', note: '', answers: {} as Record<string, Answer> })
  const { busy, error, send } = useSend(refresh)
  const [done, setDone] = useState('')
  const { fields, set } = draft
  if (!draft.loaded) return <p className="muted">Loading…</p>
  const checklist = site.settings.checklists.find(row => row.id === fields.checklistId)
  const points = checklist?.points.filter(point => point.active) ?? []
  const answerOf = (id: string): Answer => fields.answers[id] ?? { result: '', note: '' }
  const answer = (id: string, patch: Partial<Answer>) => set({ answers: { ...fields.answers, [id]: { ...answerOf(id), ...patch } } })
  const submit = () => send(async () => {
    draft.hold()
    const { answers: _answers, ...own } = fields
    const sent = { fields, photos: [] }
    const saved = await conCall<{ snags: number; changed?: boolean }>('conInspectionSave', { ...own, projectId, requestId: draft.requestId, results: points.map(point => {
      const { result, note } = answerOf(point.id)
      // A note typed for a fault does not travel with a point that now passes.
      return { pointId: point.id, result, note: result === 'fail' ? note : '' }
    }) })
    await draft.settle(sent)
    setDone(saved.changed ? 'This inspection had already been saved. Changes made after that were not added.' : saved.snags ? `Saved. ${saved.snags} snag${saved.snags > 1 ? 's' : ''} opened.` : 'Saved. All passed.')
    refresh()
  })
  return (<Panel title="New inspection">
    <Unsent draft={draft} />
    {done && !draft.unsent && <Banner tone={done.startsWith('This') ? 'warn' : 'good'} refusal>{done}</Banner>}
    <Select label="Villa" required value={fields.unitId} items={site.units ?? []} blank="Common works" onChange={unitId => set({ unitId })} />
    <Select label="Checklist" required value={fields.checklistId} items={site.settings.checklists} onChange={checklistId => set({ checklistId, answers: {} })} />
    {points.map(point => <fieldset key={point.id}><legend>{point.label}</legend>
      <div className="con-answers">{ANSWERS.map(([id, label]) => <label className="hr-check" key={id}><input type="radio" name={point.id} checked={answerOf(point.id).result === id} onChange={() => answer(point.id, { result: id })} />{label}</label>)}</div>
      {answerOf(point.id).result === 'fail' && <Field label="What is wrong"><input maxLength={500} value={answerOf(point.id).note} onChange={event => answer(point.id, { note: event.target.value })} /></Field>}
    </fieldset>)}
    {points.length > 0 && <>
      <Select label="Contractor for any snags" value={fields.contractorId} items={contractorsOf(site)} blank="None" onChange={contractorId => set({ contractorId })} />
      <Field label="Note"><textarea rows={2} maxLength={1000} value={fields.note} onChange={event => set({ note: event.target.value })} /></Field>
    </>}
    <SendError error={error} draft={draft} />
    <Button variant="primary" busy={busy} disabled={!points.length || points.some(point => !answerOf(point.id).result)} onClick={() => { void submit() }}>Save inspection</Button>
  </Panel>)
}
