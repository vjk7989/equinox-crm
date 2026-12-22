import { OWNER_EMAIL } from './allowlist'
import { MODULES, ROLES, isPageId, type PageId, type Role } from './roles'

export type AccountStatus = 'Active' | 'Invited' | 'Deactivated'
export type User = { name: string; email: string; roleId: string; status: AccountStatus; builtIn: boolean }
export type AccessLevel = 'none' | 'view' | 'edit'
export type StoredRole = { id: string; label: string; description: string; home: PageId; view: PageId[]; create: PageId[]; ownOnly: boolean }
type StoredUser = { name: string; email: string; roleId: string; status: AccountStatus; [extra: string]: unknown }
type Override = { roleId?: string; status?: AccountStatus }
export type AccessData = { roles: StoredRole[]; users: StoredUser[]; overrides: Record<string, Override>; removed: string[] }
export type Directory = { roles: Role[]; users: User[] }

export const ADMIN_EMAIL = OWNER_EMAIL
export const EMAIL_DOMAIN = 'sterlitee.com'
export const EMPTY_DATA: AccessData = { roles: [], users: [], overrides: {}, removed: [] }

export const MAX_CUSTOM_ROLES = 50
export const MAX_CUSTOM_USERS = 200
export const MAX_NAME_LENGTH = 60
export const MAX_EMAIL_LENGTH = 100
const MAX_DESCRIPTION_LENGTH = 200

const DATA_KEY = 'sterlitee.access'
const STATUSES: AccountStatus[] = ['Active', 'Invited', 'Deactivated']
const isStatus = (value: unknown): value is AccountStatus => STATUSES.includes(value as AccountStatus)
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const pages = (value: unknown): PageId[] => (Array.isArray(value) ? value.filter((page): page is PageId => typeof page === 'string' && isPageId(page) && MODULES.includes(page)) : [])
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

export function sanitizeAccessData(raw: unknown): AccessData {
  if (!isRecord(raw)) return EMPTY_DATA
  const roles: StoredRole[] = []
  for (const item of list(raw.roles)) {
    if (!isRecord(item) || !isText(item.id) || !isText(item.label) || !isText(item.home) || !isPageId(item.home)) continue
    const view = pages(item.view)
    if (!view.includes(item.home)) continue
    if (roles.length >= MAX_CUSTOM_ROLES) break
    roles.push({ id: item.id.slice(0, MAX_NAME_LENGTH), label: item.label.trim().slice(0, MAX_NAME_LENGTH), description: typeof item.description === 'string' ? item.description.trim().slice(0, MAX_DESCRIPTION_LENGTH) : '', home: item.home, view, create: pages(item.create).filter(page => view.includes(page)), ownOnly: item.ownOnly === true })
  }
  const users: StoredUser[] = []
  for (const item of list(raw.users)) {
    if (!isRecord(item) || !isText(item.name) || !isText(item.email) || !isText(item.roleId) || !isStatus(item.status)) continue
    if (users.length >= MAX_CUSTOM_USERS) break
    users.push({ ...item, name: item.name.trim().slice(0, MAX_NAME_LENGTH), email: item.email.trim().toLowerCase().slice(0, MAX_EMAIL_LENGTH), roleId: item.roleId, status: item.status })
  }
  const overrides: Record<string, Override> = {}
  if (isRecord(raw.overrides)) {
    for (const [email, value] of Object.entries(raw.overrides)) {
      if (!isRecord(value)) continue
      if (Object.keys(overrides).length >= MAX_CUSTOM_USERS + 100) break
      overrides[email.slice(0, MAX_EMAIL_LENGTH)] = { ...(isText(value.roleId) ? { roleId: value.roleId } : {}), ...(isStatus(value.status) ? { status: value.status } : {}) }
    }
  }
  return { roles, users, overrides, removed: list(raw.removed).filter(isText).slice(0, MAX_CUSTOM_USERS + 100) }
}

export function loadAccessData(): AccessData {
  try {
    const text = localStorage.getItem(DATA_KEY)
    return text ? sanitizeAccessData(JSON.parse(text)) : EMPTY_DATA
  } catch {
    return EMPTY_DATA
  }
}

export function saveAccessData(data: AccessData) {
  try {
    localStorage.setItem(DATA_KEY, JSON.stringify(data))
  } catch {
    return
  }
}

export function clearAccessData() {
  try {
    localStorage.removeItem(DATA_KEY)
  } catch {
    return
  }
}

export const isAccessDataKey = (key: string | null) => key === null || key === DATA_KEY

export function buildDirectory(data: AccessData): Directory {
  const custom: Role[] = data.roles.map(role => ({ ...role, person: '', email: '', builtIn: false }))
  const roles = [...ROLES, ...custom]
  const override = data.overrides[ADMIN_EMAIL]
  const builtInUsers: User[] = data.removed.includes(ADMIN_EMAIL) ? [] : [{ name: 'Admin', email: ADMIN_EMAIL, roleId: override?.roleId ?? 'admin', status: override?.status ?? 'Active', builtIn: true }]
  const createdUsers: User[] = data.users.map(user => ({ ...user, builtIn: false }))
  const users = [...builtInUsers, ...createdUsers].filter(user => roles.some(role => role.id === user.roleId))
  return { roles, users }
}

// A role id the directory does not know gets no pages at all, never admin.
const NO_ACCESS: Role = { id: 'no-access', label: 'No access', person: '', email: '', description: 'Role not found.', home: 'dashboard', view: [], create: [], ownOnly: true }

export function roleForUser(directory: Directory, user: User): Role {
  const base = directory.roles.find(role => role.id === user.roleId) ?? NO_ACCESS
  return { ...base, person: user.name, email: user.email }
}

export const findUser = (directory: Directory, email: string) => directory.users.find(user => user.email === email.trim().toLowerCase())

export function suggestEmail(name: string) {
  const words = name.toLowerCase().split(/\s+/).map(word => word.replace(/[^a-z0-9]/g, '')).filter(Boolean)
  if (!words.length) return ''
  const local = words.length > 1 ? `${words[0]}.${words[words.length - 1]}` : words[0]
  return `${local}@${EMAIL_DOMAIN}`
}

export function levelOf(role: Pick<Role, 'view' | 'create'>, page: PageId): AccessLevel {
  if (role.create.includes(page)) return 'edit'
  return role.view.includes(page) ? 'view' : 'none'
}

export const isRoleEditable = (role: Role) => !role.builtIn

export type RoleForm = { label: string; description: string; home: PageId; levels: Record<string, AccessLevel>; ownOnly: boolean }

export function validateRole(form: RoleForm, roles: Role[], editingId: string | null): Record<string, string> {
  const errors: Record<string, string> = {}
  const name = form.label.trim()
  if (!name) errors.label = 'Role name is required'
  else if (name.length > MAX_NAME_LENGTH) errors.label = `Role name must be at most ${MAX_NAME_LENGTH} characters`
  else if (roles.some(role => role.id !== editingId && role.label.toLowerCase() === name.toLowerCase())) errors.label = 'A role with this name already exists'
  else if (!editingId && roles.filter(role => !role.builtIn).length >= MAX_CUSTOM_ROLES) errors.label = `Limit reached: at most ${MAX_CUSTOM_ROLES} custom roles`
  const viewable = MODULES.filter(page => form.levels[page] === 'view' || form.levels[page] === 'edit')
  if (!viewable.length) errors.levels = 'Give the role View or Edit access to at least one module'
  else if (!viewable.includes(form.home)) errors.home = 'Landing page must be a module this role can view'
  return errors
}

export function roleFromForm(form: RoleForm, id: string): StoredRole {
  const view = MODULES.filter(page => form.levels[page] === 'view' || form.levels[page] === 'edit')
  return { id, label: form.label.trim().slice(0, MAX_NAME_LENGTH), description: form.description.trim().slice(0, MAX_DESCRIPTION_LENGTH), home: form.home, view, create: view.filter(page => form.levels[page] === 'edit'), ownOnly: form.ownOnly }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const MIN_PASSWORD = 8
export const USERNAME_PATTERN = /^(?!__.*__$)[a-z0-9._-]{3,30}$/

export function validateCredentials(form: { username: string; tempPassword: string }): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!form.username.trim()) errors.username = 'Username is required'
  else if (!USERNAME_PATTERN.test(form.username.trim())) errors.username = 'Use 3-30 lowercase letters, digits, dots, dashes or underscores'
  if (!form.tempPassword) errors.tempPassword = 'Temporary password is required'
  else if (form.tempPassword.length < MIN_PASSWORD) errors.tempPassword = `Password must be at least ${MIN_PASSWORD} characters`
  return errors
}

export function validateUser(form: { name: string; email: string }, users: User[]): Record<string, string> {
  const errors: Record<string, string> = {}
  const email = form.email.trim().toLowerCase()
  if (!form.name.trim()) errors.name = 'Full name is required'
  else if (form.name.trim().length > MAX_NAME_LENGTH) errors.name = `Name must be at most ${MAX_NAME_LENGTH} characters`
  if (!email) errors.email = 'Email is required'
  else if (email.length > MAX_EMAIL_LENGTH) errors.email = `Email must be at most ${MAX_EMAIL_LENGTH} characters`
  else if (!EMAIL_PATTERN.test(email)) errors.email = 'Enter a valid email address'
  else if (users.some(user => user.email === email)) errors.email = 'A user with this email already exists'
  else if (users.filter(user => !user.builtIn).length >= MAX_CUSTOM_USERS) errors.email = `Limit reached: at most ${MAX_CUSTOM_USERS} created users`
  return errors
}

export const saveRole = (data: AccessData, role: StoredRole): AccessData => ({ ...data, roles: data.roles.some(item => item.id === role.id) ? data.roles.map(item => (item.id === role.id ? role : item)) : [...data.roles, role] })
export const deleteRole = (data: AccessData, roleId: string): AccessData => ({ ...data, roles: data.roles.filter(role => role.id !== roleId) })
export const addUser = (data: AccessData, user: StoredUser): AccessData => ({ ...data, users: [...data.users, { ...user, email: user.email.trim().toLowerCase().slice(0, MAX_EMAIL_LENGTH), name: user.name.trim().slice(0, MAX_NAME_LENGTH) }] })

function patchUser(data: AccessData, user: User, patch: Override): AccessData {
  if (user.builtIn) return { ...data, overrides: { ...data.overrides, [user.email]: { ...data.overrides[user.email], ...patch } } }
  return { ...data, users: data.users.map(item => (item.email === user.email ? { ...item, ...patch } : item)) }
}

export const setUserRole = (data: AccessData, user: User, roleId: string) => patchUser(data, user, { roleId })
export const setUserStatus = (data: AccessData, user: User, status: AccountStatus) => patchUser(data, user, { status })

export function removeUser(data: AccessData, user: User): AccessData {
  if (!user.builtIn) return { ...data, users: data.users.filter(item => item.email !== user.email) }
  const { [user.email]: _dropped, ...overrides } = data.overrides
  return { ...data, overrides, removed: [...data.removed, user.email] }
}
