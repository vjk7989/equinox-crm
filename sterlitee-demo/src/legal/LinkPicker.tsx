import { useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { SUBJECT_KINDS, type SubjectKind } from '../../functions/src/legal/legalLib'
import { useMaskName } from '../crm/mask'
import { IconButton } from '../ui/Button'
import { KIND_LABELS, named, type Choices, type Link } from './legalTypes'

// Read-only, it names what a record is linked to, as far as this person's own records reach.
export function LinkPicker({ links, choices, onChange, readOnly = false }: { links: Link[]; choices: Choices; onChange: (links: Link[]) => void; readOnly?: boolean }) {
  const mask = useMaskName()
  const kinds = SUBJECT_KINDS.filter(kind => choices[kind]?.length)
  const [kind, setKind] = useState<SubjectKind | ''>('')
  // Removing a link takes its button away, so focus goes to the next thing to pick.
  const [removed, setRemoved] = useState(0)
  const pick = useRef<HTMLSelectElement>(null)
  useEffect(() => { if (removed) pick.current?.focus() }, [removed])
  const add = (id: string) => {
    if (kind && id && !links.some(link => link.kind === kind && link.id === id)) onChange([...links, { kind, id }])
  }
  const labelOf = (link: Link) => named(choices[link.kind] ?? []).find(item => item.id === link.id)?.label ?? 'not in your records'
  const blocked = SUBJECT_KINDS.filter(item => choices[item] === null).map(item => `${KIND_LABELS[item].toLowerCase()}s`)
  if (readOnly && !links.length) return null
  return (<fieldset><legend>{readOnly ? 'Linked to' : 'Linked to (up to 10)'}</legend>
    {links.map(link => <div className="cset-row" key={link.kind + link.id}>
      <span>{KIND_LABELS[link.kind]}: {mask(labelOf(link))}</span>
      {!readOnly && <IconButton label={`Remove link ${KIND_LABELS[link.kind]}`} icon={<X size={14} />} onClick={() => { onChange(links.filter(other => other !== link)); setRemoved(count => count + 1) }} />}
    </div>)}
    {!readOnly && blocked.length > 0 && <p className="muted">Your role cannot read {blocked.join(', ')}, so they cannot be linked here.</p>}
    {!readOnly && links.length < 10 && kinds.length > 0 && <>
      <label className="in"><span>Link to a</span><select ref={pick} value={kind} onChange={event => setKind(event.target.value as SubjectKind)}><option value="">Choose…</option>{kinds.map(item => <option key={item} value={item}>{KIND_LABELS[item]}</option>)}</select></label>
      {kind && <label className="in"><span>{KIND_LABELS[kind]}</span><select value="" onChange={event => add(event.target.value)}><option value="">Choose…</option>{named(choices[kind] ?? []).map(item => <option key={item.id} value={item.id}>{mask(item.label)}</option>)}</select></label>}
    </>}
  </fieldset>)
}
