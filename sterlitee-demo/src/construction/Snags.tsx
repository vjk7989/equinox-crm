import { useEffect, useState } from 'react'
import { Badge } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import { conCall, uploadPhotos, useDraft, type SiteData, type Snag } from './conClient'
import { contractorsOf, PhotoPicker, Select, SendError, SentPhotos, Unsent, useMask, useSend } from './siteUi'

type Props = { site: SiteData; projectId: string; email: string; refresh: () => void }
const STATUS = { open: ['bad', 'Open'], fixed: ['warn', 'To re-inspect'], closed: ['good', 'Closed'] } as const
export const villaName = (site: SiteData, unitId: string) => (unitId ? `Villa ${site.units?.find(unit => unit.id === unitId)?.label ?? '(removed)'}` : 'Common works')

export function Snags(props: Props) {
  const { site } = props
  const mask = useMask()
  const [opened, setOpened] = useState<string | null>(null)
  const [unitId, setUnitId] = useState('')
  const [closed, setClosed] = useState(false)
  const [done, setDone] = useState('')
  const snag = site.snags?.find(row => row.id === opened)
  if (opened === '' || snag) return <SnagForm key={opened} {...props} snag={snag} onClose={message => { setDone(message); setOpened(null) }} />
  const shown = (site.snags ?? []).filter(row => (row.status === 'closed') === closed && (!unitId || row.unitId === unitId))
  return (<>
    {done && <Banner tone="good" refusal>{done}</Banner>}
    {site.canManage && <Button variant="primary" onClick={() => { setDone(''); setOpened('') }}>New snag</Button>}
    <Select label="Villa" required value={unitId} items={site.units ?? []} blank="All" onChange={setUnitId} />
    <label className="hr-check"><input type="checkbox" checked={closed} onChange={event => setClosed(event.target.checked)} />Show closed</label>
    {!shown.length && <p className="muted">No snags.</p>}
    {shown.map(row => <button type="button" className="con-item" key={row.id} onClick={() => { setDone(''); setOpened(row.id) }}>
      <span><b>{mask(row.title)}</b><small className="muted">{villaName(site, row.unitId)}</small></span>
      <Badge tone={STATUS[row.status][0]}>{STATUS[row.status][1]}</Badge>
    </button>)}
  </>)
}

function SnagForm({ site, projectId, email, refresh, snag, onClose }: Props & { snag?: Snag; onClose: (message: string) => void }) {
  const mask = useMask()
  const draft = useDraft(`${email}|snag|${projectId}|${snag?.id ?? 'new'}`, {
    unitId: snag?.unitId ?? '', typeId: snag?.typeId ?? '', title: snag?.title ?? '', description: snag?.description ?? '', contractorId: snag?.contractorId ?? '', note: '',
  })
  const { busy, error, send } = useSend(refresh)
  const { fields, photos, set } = draft
  const [preparing, setPreparing] = useState(false)
  const [notAdded, setNotAdded] = useState('')
  // A closed snag takes nothing more, so nothing of it waits to be sent: often it is this phone's own lost reply.
  useEffect(() => {
    if (!draft.loaded || snag?.status !== 'closed' || !draft.unsent) return
    setNotAdded([fields.note, fields.description !== snag.description ? fields.description : ''].filter(Boolean).join(' · '))
    void draft.clear()
  }, [draft.loaded, draft.unsent, snag?.status])
  if (!draft.loaded) return <p className="muted">Loading…</p>
  const locked = !site.canManage || snag?.status === 'closed'
  const edited = Boolean(snag) && (['unitId', 'typeId', 'title', 'description', 'contractorId'] as const).some(key => fields[key] !== snag![key])
  const finish = async (message: string) => { await draft.settle({ fields, photos }, Boolean(snag)); refresh(); onClose(message) }
  const save = (fixed?: boolean) => send(async () => {
    draft.hold()
    const { requestId } = draft
    // A new snag's id is its request id: if the reply was lost, the list already shows it.
    const before = snag ?? site.snags?.find(row => row.id === requestId)
    const addPhotos = await uploadPhotos(projectId, photos, draft.uploaded)
    const { note: _note, ...own } = fields
    await conCall('conSnagSave', { ...own, projectId, requestId, addPhotos, ...(fixed === undefined ? {} : { fixed }), ...(before ? { id: before.id, rev: before.rev } : {}) })
    await finish(fixed ? 'Snag saved, ready to re-inspect.' : 'Snag saved.')
  })
  const reinspect = (passed: boolean) => send(async () => {
    draft.hold()
    const requestId = `${draft.requestId}-${passed ? 'pass' : 'fail'}`
    const addPhotos = await uploadPhotos(projectId, photos, draft.uploaded)
    // Edits made just before go first, so closing the snag does not lose them.
    const { note, ...own } = fields
    const rev = edited ? (await conCall<{ rev: number }>('conSnagSave', { ...own, projectId, requestId: draft.requestId, id: snag!.id, rev: snag!.rev })).rev : snag!.rev
    await conCall('conSnagReinspect', { id: snag!.id, rev, requestId, passed, note, addPhotos })
    await finish(passed ? 'Snag closed.' : 'Snag opened again.')
  })
  const input = (label: string, key: 'title' | 'description' | 'note', max: number, required = false) => <Field label={label} required={required}>
    {key === 'title'
      ? <input maxLength={max} value={locked ? mask(fields[key]) : fields[key]} readOnly={locked || busy} onChange={event => set({ [key]: event.target.value })} />
      : <textarea rows={3} maxLength={max} value={locked ? mask(fields[key]) : fields[key]} readOnly={locked || busy} onChange={event => set({ [key]: event.target.value })} />}
  </Field>
  return (<Panel title={snag ? 'Snag' : 'New snag'}>
    <Button disabled={busy} onClick={() => onClose('')}>Back to the list</Button>
    {snag && <p><Badge tone={STATUS[snag.status][0]}>{STATUS[snag.status][1]}</Badge></p>}
    <Unsent draft={draft} />
    {notAdded && <Banner tone="warn">This snag is closed. Not added: {mask(notAdded)}</Banner>}
    <Select label="Villa" required value={fields.unitId} items={site.units ?? []} blank="Common works" disabled={locked || busy} onChange={unitId => set({ unitId })} />
    {input('What is wrong', 'title', 200, true)}
    <Select label="Kind" value={fields.typeId} items={site.settings.snagTypes} disabled={locked || busy} onChange={typeId => set({ typeId })} />
    <Select label="Contractor" value={fields.contractorId} items={contractorsOf(site)} blank="None" disabled={locked || busy} onChange={contractorId => set({ contractorId })} />
    {input('Details', 'description', 2000)}
    {snag && <SentPhotos kind="snag" id={snag.id} photos={snag.photos} />}
    {!locked && <PhotoPicker photos={photos} disabled={busy} onChange={draft.setPhotos} onWorking={setPreparing} />}
    <SendError error={error} draft={draft} />
    {!locked && <>
      <Button variant="primary" busy={busy} disabled={preparing || !fields.title.trim()} onClick={() => { void save() }}>Save snag</Button>
      {snag?.status === 'open' && <Button disabled={busy || preparing || !fields.title.trim()} onClick={() => { void save(true) }}>Fixed, ready to re-inspect</Button>}
      {snag?.status === 'fixed' && <fieldset><legend>Re-inspection</legend>
        {input('Note', 'note', 1000)}
        <Button disabled={busy || preparing || (edited && !fields.title.trim())} onClick={() => { void reinspect(true) }}>Passed, close it</Button>
        <Button disabled={busy || preparing || (edited && !fields.title.trim())} onClick={() => { void reinspect(false) }}>Failed, open again</Button>
      </fieldset>}
    </>}
  </Panel>)
}
