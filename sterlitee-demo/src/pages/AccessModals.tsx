import { useState } from 'react'
import { X } from 'lucide-react'
import { MODULES, PAGE_LABELS, PASSWORD, type PageId, type Role } from '../auth/roles'
import { MAX_EMAIL_LENGTH, MAX_NAME_LENGTH, levelOf, roleFromForm, suggestEmail, validateRole, validateUser, type AccessLevel, type AccountStatus, type RoleForm, type StoredRole, type User } from '../auth/directory'

const LEVELS: { id: AccessLevel; label: string }[] = [{ id: 'none', label: 'None' }, { id: 'view', label: 'View' }, { id: 'edit', label: 'Edit' }]

const initialForm = (role: Role | null): RoleForm => ({
  label: role?.label ?? '',
  description: role?.description ?? '',
  home: role?.home ?? 'dashboard',
  levels: Object.fromEntries(MODULES.map(page => [page, role ? levelOf(role, page) : 'none'])),
  ownOnly: role?.ownOnly ?? false,
})

export function RoleModal({ roles, editing, onClose, onSave }: { roles: Role[]; editing: Role | null; onClose: () => void; onSave: (role: StoredRole) => void }) {
  const [form, setForm] = useState<RoleForm>(() => initialForm(editing))
  const [errors, setErrors] = useState<Record<string, string>>({})
  const viewable = MODULES.filter(page => form.levels[page] !== 'none')
  const home: PageId = viewable.includes(form.home) ? form.home : viewable[0] ?? form.home
  const submit = () => {
    const next = { ...form, home }
    const found = validateRole(next, roles, editing?.id ?? null)
    setErrors(found)
    if (!Object.keys(found).length) onSave(roleFromForm(next, editing?.id ?? 'custom-' + Date.now().toString(36)))
  }
  return (
    <div className="ov" onMouseDown={onClose}>
      <div className="modal wide" onMouseDown={e => e.stopPropagation()}>
        <div className="mo-h">{editing ? 'Edit role' : 'New role'}<button className="ico" onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <label className="in"><span>Role name</span><input value={form.label} maxLength={MAX_NAME_LENGTH} onChange={e => setForm({ ...form, label: e.target.value })} autoFocus />{errors.label && <em className="err">{errors.label}</em>}</label>
          <label className="in"><span>Description</span><input value={form.description} maxLength={200} onChange={e => setForm({ ...form, description: e.target.value })} /></label>
          <label className="in"><span>Landing page</span>
            <select value={home} onChange={e => setForm({ ...form, home: e.target.value as PageId })} disabled={!viewable.length}>{viewable.map(page => <option key={page} value={page}>{PAGE_LABELS[page]}</option>)}</select>
            {errors.home && <em className="err">{errors.home}</em>}</label>
          <div className="in"><span>Permissions</span>
            <table className="tbl small perm"><thead><tr><th>Module</th>{LEVELS.map(level => <th key={level.id}>{level.label}</th>)}</tr></thead>
              <tbody>{MODULES.map(page => <tr key={page}><td>{PAGE_LABELS[page]}</td>{LEVELS.map(level => <td key={level.id}><input type="radio" name={'perm-' + page} aria-label={`${PAGE_LABELS[page]} ${level.label}`} checked={form.levels[page] === level.id} onChange={() => setForm({ ...form, levels: { ...form.levels, [page]: level.id } })} /></td>)}</tr>)}</tbody></table>
            <small className="muted">Edit includes creating records.</small>
            {errors.levels && <em className="err">{errors.levels}</em>}</div>
          <label className="chk-row"><input type="checkbox" checked={form.ownOnly} onChange={e => setForm({ ...form, ownOnly: e.target.checked })} />Only own records<small>Leads, Deals, Site Visits and Tasks are limited to records assigned to the user.</small></label>
        </div>
        <div className="mo-f"><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={submit}>{editing ? 'Save role' : 'Create role'}</button></div>
      </div>
    </div>
  )
}

export function UserModal({ roles, users, onClose, onSave }: { roles: Role[]; users: User[]; onClose: () => void; onSave: (user: { name: string; email: string; roleId: string; status: AccountStatus }) => void }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [emailEdited, setEmailEdited] = useState(false)
  const [roleId, setRoleId] = useState(roles[1]?.id ?? roles[0].id)
  const [status, setStatus] = useState<AccountStatus>('Invited')
  const [errors, setErrors] = useState<Record<string, string>>({})
  const submit = () => {
    const found = validateUser({ name, email }, users)
    setErrors(found)
    if (!Object.keys(found).length) onSave({ name, email, roleId, status })
  }
  return (
    <div className="ov" onMouseDown={onClose}>
      <div className="modal" onMouseDown={e => e.stopPropagation()}>
        <div className="mo-h">Invite user<button className="ico" onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b one">
          <label className="in"><span>Full name</span><input value={name} maxLength={MAX_NAME_LENGTH} autoFocus onChange={e => { setName(e.target.value); if (!emailEdited) setEmail(suggestEmail(e.target.value)) }} />{errors.name && <em className="err">{errors.name}</em>}</label>
          <label className="in"><span>Email</span><input value={email} maxLength={MAX_EMAIL_LENGTH} onChange={e => { setEmail(e.target.value); setEmailEdited(true) }} placeholder="firstname.lastname@sterlitee.in" />{errors.email && <em className="err">{errors.email}</em>}</label>
          <label className="in"><span>Role</span><select value={roleId} onChange={e => setRoleId(e.target.value)}>{roles.map(role => <option key={role.id} value={role.id}>{role.label}</option>)}</select></label>
          <label className="in"><span>Status</span><select value={status} onChange={e => setStatus(e.target.value as AccountStatus)}><option>Active</option><option>Invited</option></select></label>
          <div className="in"><span>Password</span><div className="ro">{PASSWORD}</div><small className="muted">Demo password, the same for every account.</small></div>
        </div>
        <div className="mo-f"><button className="btn" onClick={onClose}>Cancel</button><button className="btn pri" onClick={submit}>Invite user</button></div>
      </div>
    </div>
  )
}
