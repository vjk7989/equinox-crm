import { useState } from 'react'
import { useMaskName } from '../crm/mask'
import { fmtDate, inr } from '../data/util'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { groupItems, LEVELS, withPeople, type DrillItem } from './commandDrill'

const NAMES = { project: 'Project', person: 'Person', customer: 'Customer' }
const money = (paise: number) => inr(paise / 100)

// Company, then project, person, customer and the records themselves.
export function DrillView({ title, gst, items, loading, failed, onClose }: { title: string; gst?: string; items: DrillItem[]; loading: boolean; failed: boolean; onClose: () => void }) {
  const [path, setPath] = useState<string[]>([])
  const name = useMaskName()
  const shown = withPeople(items).filter(item => path.every((key, index) => item[LEVELS[index]] === key))
  const level = LEVELS[path.length]
  const priced = items.some(item => item.paise !== undefined)
  const total = shown.reduce((sum, item) => sum + (item.paise ?? 0), 0)
  const amountHeader = gst ? `Amount, ${gst}` : 'Amount'
  return (<>
    <div className="hr-actions cc-trail">
      <Button size="sm" onClick={onClose}>Back to figures</Button>
      <Button size="sm" disabled={!path.length} onClick={() => setPath([])}>Company</Button>
      {path.map((key, index) => <Button size="sm" key={index} disabled={index === path.length - 1} onClick={() => setPath(path.slice(0, index + 1))}>{name(key)}</Button>)}
    </div>
    <h3>{title}</h3>
    {!loading && !failed && <p className="muted">{shown.length} {shown.length === 1 ? 'record' : 'records'}{priced && ` · ${money(total)}${gst ? ` ${gst}` : ''}`}</p>}
    {failed ? <p role="alert">Could not load the records.</p> : level
      ? <DataList label={`By ${NAMES[level].toLowerCase()}`} loading={loading} empty={{ message: 'Nothing here.' }} rows={groupItems(shown, level)} rowKey={group => group.key} onOpen={group => setPath([...path, group.key])} columns={[
        { key: 'name', header: NAMES[level], render: group => name(group.key) },
        { key: 'count', header: 'Records', render: group => group.count },
        ...(priced ? [{ key: 'amount', header: amountHeader, render: (group: { paise: number }) => money(group.paise) }] : []),
      ]} />
      : <DataList label="Records" loading={loading} empty={{ message: 'Nothing here.' }} rows={shown} rowKey={item => item.id} onOpen={item => { location.hash = item.href }} columns={[
        { key: 'what', header: 'Record', render: item => name(item.label) },
        { key: 'date', header: 'Date', render: item => (item.date ? fmtDate(item.date) : 'No date') },
        ...(priced ? [{ key: 'amount', header: amountHeader, render: (item: DrillItem) => money(item.paise ?? 0) }] : []),
      ]} />}
  </>)
}
