import { useRef, useState } from 'react'
import { Copy, FileText, Pencil, Plus, Trash2, X } from 'lucide-react'
import { Chip, TopBar } from '../ui'
import { useCrm } from '../crm/context'
import { CHANNEL_LABELS, MAX_TEMPLATE_BODY, MAX_TEMPLATE_NAME, MAX_TEMPLATE_SUBJECT, newTemplateId, PLACEHOLDERS, removeTemplate, renderTemplate, SAMPLE_CONTEXT, upsertTemplate, validateTemplate, type Template, type TemplateChannel, type TemplateInput, type TemplatesDoc } from '../crm/templates'

type TemplatesProps = { onChange: (mutation: (doc: TemplatesDoc) => TemplatesDoc) => void }
type Editing = { id: string; isNew: boolean; input: TemplateInput }

function TemplateModal({ editing, readOnly, onClose, onSave }: { editing: Editing; readOnly: boolean; onClose: () => void; onSave: (input: TemplateInput) => Record<string, string> }) {
  const { templates } = useCrm()
  const [input, setInput] = useState(editing.input)
  const [errors, setErrors] = useState<Record<string, string>>({})
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  const insert = (placeholder: string) => {
    const token = `{{${placeholder}}}`
    const element = bodyRef.current
    const start = element?.selectionStart ?? input.body.length
    const end = element?.selectionEnd ?? input.body.length
    const body = input.body.slice(0, start) + token + input.body.slice(end)
    setInput({ ...input, body })
    requestAnimationFrame(() => {
      element?.focus()
      element?.setSelectionRange(start + token.length, start + token.length)
    })
  }
  const submit = () => {
    const found = validateTemplate(input, templates, editing.isNew ? undefined : editing.id)
    setErrors(found)
    if (!Object.keys(found).length) onSave(input)
  }
  return (
    <div className="ov" onMouseDown={onClose}>
      <div className="modal xl" onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">{readOnly ? 'Template' : editing.isNew ? 'New template' : 'Edit template'}<button className="ico" onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b tpl-edit">
          <div className="tpl-form">
            <label className="in"><span>Channel</span><select value={input.channel} disabled={readOnly || !editing.isNew} onChange={event => setInput({ ...input, channel: event.target.value as TemplateChannel })}><option value="whatsapp">WhatsApp</option><option value="email">Email</option></select></label>
            <label className="in"><span>Name</span><input value={input.name} maxLength={MAX_TEMPLATE_NAME} disabled={readOnly} onChange={event => setInput({ ...input, name: event.target.value })} autoFocus />{errors.name && <em className="err">{errors.name}</em>}</label>
            {input.channel === 'email' && <label className="in"><span>Subject</span><input value={input.subject} maxLength={MAX_TEMPLATE_SUBJECT} disabled={readOnly} onChange={event => setInput({ ...input, subject: event.target.value })} />{errors.subject && <em className="err">{errors.subject}</em>}</label>}
            <label className="in"><span>Body ({input.body.length}/{MAX_TEMPLATE_BODY})</span><textarea ref={bodyRef} rows={10} value={input.body} disabled={readOnly} onChange={event => setInput({ ...input, body: event.target.value })} />{errors.body && <em className="err">{errors.body}</em>}</label>
            {!readOnly && <div className="in"><span>Insert placeholder</span><div className="ph-btns">{PLACEHOLDERS.map(name => <button key={name} type="button" className="btn" onClick={() => insert(name)}>{`{{${name}}}`}</button>)}</div></div>}
          </div>
          <div className="tpl-preview">
            <span className="muted">Preview with a sample lead</span>
            <div className={'preview ' + input.channel}>
              {input.channel === 'email' && <b>{renderTemplate(input.subject, SAMPLE_CONTEXT) || 'No subject'}</b>}
              <p>{renderTemplate(input.body, SAMPLE_CONTEXT) || 'Nothing to preview yet.'}</p>
            </div>
          </div>
        </div>
        <div className="mo-f"><button className="btn" onClick={onClose}>{readOnly ? 'Close' : 'Cancel'}</button>{!readOnly && <button className="btn pri" onClick={submit}>{editing.isNew ? 'Create template' : 'Save template'}</button>}</div>
      </div>
    </div>
  )
}

export function Templates({ onChange }: TemplatesProps) {
  const { templates, statuses, role, user, missing, notify } = useCrm()
  const canEdit = role.create.includes('templates')
  const [channel, setChannel] = useState<'' | TemplateChannel>('')
  const [editing, setEditing] = useState<Editing | null>(null)
  const list = templates.filter(template => !channel || template.channel === channel)
  const blank = (kind: TemplateChannel): Editing => ({ id: newTemplateId(), isNew: true, input: { name: '', channel: kind, subject: '', body: '' } })
  const open = (template: Template): Editing => ({ id: template.id, isNew: false, input: { name: template.name, channel: template.channel, subject: template.subject ?? '', body: template.body } })
  const duplicate = (template: Template) => {
    const names = new Set(templates.filter(item => item.channel === template.channel).map(item => item.name.toLowerCase()))
    let name = `${template.name} (copy)`.slice(0, MAX_TEMPLATE_NAME)
    for (let index = 2; names.has(name.toLowerCase()); index += 1) name = `${template.name} (copy ${index})`.slice(0, MAX_TEMPLATE_NAME)
    const input: TemplateInput = { name, channel: template.channel, subject: template.subject ?? '', body: template.body }
    const id = newTemplateId()
    onChange(doc => upsertTemplate(doc, id, input, user.name))
  }
  const remove = (template: Template) => {
    const using = statuses.filter(status => status.autoTemplateId === template.id)
    if (using.length) return notify(`"${template.name}" is auto-sent by ${using.map(status => status.label).join(', ')}. Change that status first.`)
    if (confirm(`Delete template "${template.name}"?`)) onChange(doc => removeTemplate(doc, template.id))
  }
  const formatDate = (stamp: number) => (stamp ? new Date(stamp).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—')
  return (
    <>
      <TopBar title="Templates" icon={<FileText size={16} />}>
        <span className="count">{list.length}</span>
        <label className="sel"><select aria-label="Channel" value={channel} onChange={event => setChannel(event.target.value as '' | TemplateChannel)}><option value="">All channels</option><option value="whatsapp">WhatsApp</option><option value="email">Email</option></select></label>
        {canEdit && <button className="btn pri" onClick={() => setEditing(blank(channel || 'whatsapp'))}><Plus size={14} />New</button>}
      </TopBar>
      {missing.includes('templates') && <div className="note tpl-note">Shared templates are not available yet. Changes are saved on this device only.</div>}
      <div className="tbl-wrap">
        <table className="tbl small">
          <thead><tr><th style={{ minWidth: 200 }}>Name</th><th>Channel</th><th style={{ minWidth: 320 }}>Preview</th><th>Updated by</th><th>Updated</th><th>Actions</th></tr></thead>
          <tbody>{list.map(template => (
            <tr key={template.id}>
              <td>{template.name}</td>
              <td><Chip v={CHANNEL_LABELS[template.channel]} color={template.channel === 'whatsapp' ? 'green' : 'blue'} /></td>
              <td className="muted">{template.channel === 'email' && template.subject ? template.subject + ' · ' : ''}{template.body.replace(/\s+/g, ' ')}</td>
              <td>{template.updatedBy || '—'}</td>
              <td>{formatDate(template.updatedAt)}</td>
              <td><span className="acts">
                <button className="ico solo" title={canEdit ? 'Edit' : 'View'} onClick={() => setEditing(open(template))}><Pencil size={14} /></button>
                {canEdit && <button className="ico solo" title="Duplicate" onClick={() => duplicate(template)}><Copy size={14} /></button>}
                {canEdit && <button className="ico solo" title="Delete" onClick={() => remove(template)}><Trash2 size={14} /></button>}
              </span></td>
            </tr>))}</tbody>
        </table>
        {!list.length && <div className="empty">No templates yet.</div>}
      </div>
      {editing && <TemplateModal key={editing.id} editing={editing} readOnly={!canEdit} onClose={() => setEditing(null)} onSave={input => {
        onChange(doc => upsertTemplate(doc, editing.id, input, user.name))
        setEditing(null)
        return {}
      }} />}
    </>
  )
}
