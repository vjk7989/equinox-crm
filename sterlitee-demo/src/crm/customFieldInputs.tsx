import { useState } from 'react'
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage'
import { activeListItems, editableDefs, validateValues, visibleDefs, type CustomValue, type FieldDef, type ValidationResult } from '../../functions/src/crm/customFieldsLib'
import { labelOf, type Lists } from '../../functions/src/crm/listsLib'
import { storage } from '../firebase'
import { compressImage } from '../imageCompress'
import { itemsOfList } from './columns'
import { CommitInput } from './fields'
import { useCrm } from './context'
import { useCrmSettings } from './crmSettings'

export type CustomValues = Record<string, CustomValue>
export const MAX_FILE_BYTES = 10 * 1024 * 1024

export const customValuesOf = (record: Record<string, unknown>): CustomValues =>
  typeof record.custom === 'object' && record.custom !== null && !Array.isArray(record.custom) ? (record.custom as CustomValues) : {}

// Checks values against the admin's definitions for what this role may edit. `partial` is for edits of one field.
export const checkCustom = (fields: FieldDef[], entity: string, role: string, lists: Lists, values: unknown, partial: boolean): ValidationResult =>
  validateValues(fields.filter(def => def.entity === entity), values, role, { lists: activeListItems(lists), partial })

// Defs grouped by their section, in admin order; fields without a section come first.
export const groupBySection = (defs: FieldDef[]): { section: string; defs: FieldDef[] }[] => {
  const groups: { section: string; defs: FieldDef[] }[] = []
  for (const def of defs) {
    const group = groups.find(item => item.section === def.section)
    if (group) group.defs.push(def)
    else groups.push({ section: def.section, defs: [def] })
  }
  return groups.sort((a, b) => Number(Boolean(a.section)) - Number(Boolean(b.section)))
}

export const filePath = (entity: string, recordId: string, fieldId: string, name: string) => `custom/${entity}/${recordId}/${fieldId}/${name.replace(/[^\w.-]/g, '_')}`
const fileName = (path: string) => path.split('/').pop() ?? path

type InputsProps = { entity: string; recordId?: string; values: CustomValues; errors?: Record<string, string>; readOnly?: boolean; only?: (def: FieldDef) => boolean; onChange: (id: string, value: CustomValue) => void }

// One input per custom field this role may see; read-only where the role may not edit it.
export function CustomFieldInputs({ entity, recordId, values, errors = {}, readOnly, only, onChange }: InputsProps) {
  const { role } = useCrm()
  const { fields, lists } = useCrmSettings()
  const [busy, setBusy] = useState('')
  const [uploadError, setUploadError] = useState('')
  const editable = new Set(editableDefs(fields, entity, role.id).map(def => def.id))
  const upload = async (def: FieldDef, file: File | undefined) => {
    if (!file || !recordId) return
    setUploadError('')
    setBusy(def.id)
    try {
      const sent = await compressImage(file)
      if (sent.size > MAX_FILE_BYTES) return setUploadError('Files can be 10 MB at most')
      const path = filePath(entity, recordId, def.id, file.name)
      await uploadBytes(ref(storage, path), sent)
      onChange(def.id, path)
    } catch {
      setUploadError('Upload failed. Try again')
    } finally {
      setBusy('')
    }
  }
  const open = (path: string) => { void getDownloadURL(ref(storage, path)).then(url => window.open(url, '_blank', 'noopener')) }
  const input = (def: FieldDef) => {
    const value = values[def.id]
    const disabled = readOnly || !editable.has(def.id)
    const label = def.label + (def.required ? ' (required)' : '')
    const described = { 'aria-required': def.required || undefined, 'aria-invalid': errors[def.id] ? true : undefined, 'aria-describedby': errors[def.id] ? `cf-err-${def.id}` : undefined }
    const items = itemsOfList(lists, def.listId)
    const shown = (id: string) => labelOf(items, id)
    switch (def.type) {
      case 'checkbox':
        return <label className="hr-check"><input type="checkbox" {...described} checked={value === true} disabled={disabled} onChange={event => onChange(def.id, event.target.checked)} />{label}</label>
      case 'select':
        return <label className="in"><span>{label}</span><select {...described} value={typeof value === 'string' ? value : ''} disabled={disabled} onChange={event => onChange(def.id, event.target.value || null)}>
          <option value="">–</option>{typeof value === 'string' && value && !items.some(item => item.id === value && item.active) && <option value={value}>{shown(value)}</option>}{items.filter(item => item.active).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select></label>
      case 'multiselect': {
        const picked = Array.isArray(value) ? value : []
        return <div className="in"><span>{label}</span>{items.filter(item => item.active || picked.includes(item.id)).map(item => (
          <label className="hr-check" key={item.id}><input type="checkbox" checked={picked.includes(item.id)} disabled={disabled} onChange={event => onChange(def.id, event.target.checked ? [...picked, item.id] : picked.filter(id => id !== item.id))} />{item.label}</label>
        ))}</div>
      }
      case 'file':
        return <div className="in"><span>{label}</span>
          {typeof value === 'string' && value && <button type="button" className="btn" onClick={() => open(value)}>{fileName(value)}</button>}
          {recordId ? !disabled && <input type="file" disabled={busy === def.id} onChange={event => { void upload(def, event.target.files?.[0]); event.target.value = '' }} /> : <span className="muted">Attach after the record is saved</span>}
        </div>
      default:
        return <CommitInput key={def.id + String(value ?? '')} label={label} type={def.type === 'date' ? 'date' : 'text'} inputMode={def.type === 'number' ? 'numeric' : undefined} disabled={disabled} required={def.required} error={errors[def.id]} placeholder="–" value={value == null ? '' : String(value)} onCommit={next => onChange(def.id, next.trim() === '' ? null : next)} />
    }
  }
  const defs = visibleDefs(fields, entity, role.id).filter(def => !only || only(def))
  if (!defs.length) return null
  return <>{groupBySection(defs).map(group => (
    <div key={group.section} className="cf-section">
      {group.section && <h4>{group.section}</h4>}
      {group.defs.map(def => <div key={def.id}>{input(def)}{(errors[def.id] || (busy === '' && uploadError && def.type === 'file')) && !(errors[def.id] && !['checkbox', 'select', 'multiselect', 'file'].includes(def.type)) && <small className="ds-error" role="alert" id={`cf-err-${def.id}`}>{errors[def.id] || uploadError}</small>}</div>)}
    </div>
  ))}</>
}
