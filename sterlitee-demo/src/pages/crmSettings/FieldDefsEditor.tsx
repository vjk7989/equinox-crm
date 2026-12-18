import { Plus, Trash2 } from 'lucide-react'
import { FIELD_TYPES, type FieldDef, type FieldType } from '../../../functions/src/crm/customFieldsLib'

const TYPE_LABELS: Record<FieldType, string> = { text: 'Text', number: 'Number', date: 'Date', select: 'Dropdown', multiselect: 'Multi-select', checkbox: 'Tick box', file: 'File' }

type FieldDefsEditorProps = {
  entity: string
  defs: FieldDef[]
  // Fields already saved: their type is fixed, because stored values depend on it.
  savedKeys: Set<string>
  lists: { id: string; label: string }[]
  roles: { id: string; label: string }[]
  onChange: (defs: FieldDef[]) => void
}

function RolePicker({ title, value, roles, onChange }: { title: string; value: string[]; roles: { id: string; label: string }[]; onChange: (value: string[]) => void }) {
  return (
    <details className="cset-roles">
      <summary>{title}: {value.length ? value.length + ' roles' : 'all roles'}</summary>
      {roles.filter(role => role.id !== 'admin').map(role => (
        <label className="hr-check" key={role.id}>
          <input type="checkbox" checked={value.includes(role.id)} onChange={event => onChange(event.target.checked ? [...value, role.id] : value.filter(id => id !== role.id))} />{role.label}
        </label>
      ))}
      <span className="hr-muted">None ticked means every role. Admin always has access.</span>
    </details>
  )
}

// Custom fields of one entity. `defs` is the whole field set; only this entity's rows are shown and edited.
export function FieldDefsEditor({ entity, defs, savedKeys, lists, roles, onChange }: FieldDefsEditorProps) {
  const mine = defs.filter(def => def.entity === entity)
  const set = (target: FieldDef, patch: Partial<FieldDef>) => onChange(defs.map(def => (def === target ? { ...def, ...patch } : def)))
  const add = () => {
    const taken = new Set(defs.filter(def => def.entity === entity).map(def => def.id))
    let id = ''
    do id = 'f' + Math.random().toString(36).slice(2, 8)
    while (taken.has(id) || !/^[a-z]/.test(id))
    const order = Math.max(0, ...mine.map(def => def.order)) + 10
    onChange([...defs, { id, entity, label: '', type: 'text', required: false, order, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true }])
  }
  return (
    <div className="cset-list">
      {mine.map(def => {
        const saved = savedKeys.has(`${def.entity}/${def.id}`)
        const hasList = def.type === 'select' || def.type === 'multiselect'
        return (
          <div className={'cset-row' + (def.active ? '' : ' off')} key={def.id}>
            <input aria-label="Field name" placeholder="Field name" value={def.label} maxLength={60} onChange={event => set(def, { label: event.target.value })} />
            <select aria-label="Field type" value={def.type} disabled={saved} onChange={event => {
              const type = event.target.value as FieldType
              const { listId: _drop, ...rest } = def
              onChange(defs.map(item => (item === def ? { ...rest, type, filterable: type === 'file' ? false : def.filterable } : item)))
            }}>{FIELD_TYPES.map(type => <option key={type} value={type}>{TYPE_LABELS[type]}</option>)}</select>
            {hasList && (
              <select aria-label="List" value={def.listId ?? ''} onChange={event => set(def, { listId: event.target.value })}>
                <option value="">Choose a list</option>{lists.map(list => <option key={list.id} value={list.id}>{list.label}</option>)}
              </select>
            )}
            <input aria-label="Section" placeholder="Section" value={def.section} maxLength={40} onChange={event => set(def, { section: event.target.value })} />
            <input aria-label="Order" type="number" className="cset-num" value={def.order} onChange={event => set(def, { order: Number(event.target.value) || 0 })} />
            <label className="hr-check"><input type="checkbox" checked={def.active} onChange={event => set(def, { active: event.target.checked })} />Shown</label>
            <label className="hr-check"><input type="checkbox" checked={def.required} onChange={event => set(def, { required: event.target.checked })} />Required</label>
            <label className="hr-check"><input type="checkbox" checked={def.showInList} onChange={event => set(def, { showInList: event.target.checked })} />In list</label>
            {def.type !== 'file' && <label className="hr-check"><input type="checkbox" checked={def.filterable} onChange={event => set(def, { filterable: event.target.checked })} />Filter</label>}
            <RolePicker title="Who sees it" value={def.viewRoles} roles={roles} onChange={viewRoles => set(def, { viewRoles })} />
            <RolePicker title="Who edits it" value={def.editRoles} roles={roles} onChange={editRoles => set(def, { editRoles })} />
            {def.builtIn ? <span className="hr-muted cset-tag">Built in</span> : <button className="ico" aria-label={`Delete ${def.label || 'field'}`} onClick={() => onChange(defs.filter(item => item !== def))}><Trash2 size={14} /></button>}
          </div>
        )
      })}
      <div className="hr-actions"><button className="btn" onClick={add}><Plus size={14} />Add field</button></div>
    </div>
  )
}
