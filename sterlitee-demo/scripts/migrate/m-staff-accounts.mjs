// Creates the salespeople's username accounts, mirroring functions/src/index.ts adminCreateUser:
// usernames/{u} {email, uid}, allowlist/{email} {role, email, username}, Auth user (emailVerified, mustChangePassword claim),
// plus the access-doc user entry the Settings UI writes (status Invited). Dry-run by default; --apply needs --backup.
// Temp passwords go only to --passwords-file (must be outside the repo) and are never printed.
import { appendFileSync, mkdirSync } from 'node:fs'
import { randomInt } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { accessToken, createClient, parseArgs, PROJECT_ID, readMarker, setWrite, shouldRun, verifyBackup, writeMarker, writeReport } from './lib.mjs'

export const ID = 'm-staff-accounts'
const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
// The git root (walk up to .git), so the whole repo is off limits, not only the app folder.
const findRepoRoot = start => {
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) return dir
    if (dirname(dir) === dir) return resolve(start, '..')
  }
}
const REPO_ROOT = findRepoRoot(APP_ROOT)
const NAMES = ['Sushma', 'Archana', 'Nishanth', 'Sudeep', 'Arnab', 'Surumi', 'Kalpajit', 'Subhangini']
export const STAFF = NAMES.map(name => ({ name, username: name.toLowerCase(), email: `${name.toLowerCase()}@sterlitee.com`, role: 'executive' }))
const nameKey = value => String(value ?? '').trim().toLowerCase().replace(/\s+/g, ' ')

// Same alphabet-minus-lookalikes the app would accept (8-128 chars); 14 chars from crypto randomness.
const ALPHABET = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
export const tempPassword = (pick = randomInt) => Array.from({ length: 14 }, () => ALPHABET[pick(ALPHABET.length)]).join('')

/**
 * Pure planner. existing = { authUsers:Map<email,uid>, usernames:Map<username,email>, allowlist:Set, accessEmails:Set, hrEmployees }.
 * No Auth user: create everything (unless the username or allowlist entry is already taken: skipped).
 * Auth user exists: never touch Auth or the password; only add what is missing (username doc, allowlist entry, access entry).
 */
export function planStaff(staff, existing) {
  const toCreate = []
  const repairs = []
  const skipped = []
  for (const person of staff) {
    const uid = existing.authUsers.get(person.email)
    const usernameOwner = existing.usernames.get(person.username)
    const hasAllowlist = existing.allowlist.has(person.email)
    if (usernameOwner !== undefined && usernameOwner !== person.email) { skipped.push({ username: person.username, email: person.email, reasons: ['username taken by another email'] }); continue }
    if (uid === undefined) {
      const reasons = [...(usernameOwner !== undefined ? ['username taken'] : []), ...(hasAllowlist ? ['allowlist entry exists'] : [])]
      if (reasons.length) skipped.push({ username: person.username, email: person.email, reasons })
      else toCreate.push(person)
      continue
    }
    const add = { username: usernameOwner === undefined, allowlist: !hasAllowlist, access: !existing.accessEmails.has(person.email) }
    if (add.username || add.allowlist || add.access) repairs.push({ person, uid, add })
    else skipped.push({ username: person.username, email: person.email, reasons: ['already complete'] })
  }
  const accessAdds = [...toCreate, ...repairs.filter(item => item.add.access).map(item => item.person)].filter(person => !existing.accessEmails.has(person.email))
  const hrLinks = staff.map(person => ({
    username: person.username,
    matches: existing.hrEmployees.filter(emp => String(emp.email ?? '').toLowerCase() === person.email || [emp.name, emp.crmName].some(value => nameKey(value) === nameKey(person.name) || nameKey(value).split(' ')[0] === nameKey(person.name))).map(emp => ({ id: emp.id, name: emp.name, email: emp.email, by: String(emp.email ?? '').toLowerCase() === person.email ? 'email' : 'name' })),
  }))
  return { toCreate, repairs, skipped, accessAdds, hrLinks }
}

export function addAccessUsers(accessDoc, people, now = Date.now()) {
  const doc = { ...(accessDoc?.doc ?? {}) }
  const users = Array.isArray(doc.users) ? [...doc.users] : []
  for (const person of people) if (!users.some(user => String(user?.email).toLowerCase() === person.email)) users.push({ name: person.name, email: person.email, roleId: person.role, status: 'Invited' })
  return { ...doc, users, updatedAt: now }
}

// --- Identity Toolkit (REST, gcloud token) ---
export function identityClient(request = identityRequest) {
  const base = `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}`
  return {
    async lookup(emails) {
      const res = await request(`${base}/accounts:lookup`, { email: emails })
      return new Map((res.users ?? []).map(user => [String(user.email).toLowerCase(), String(user.localId)]))
    },
    async create({ email, name, password }) {
      const res = await request(`${base}/accounts`, { email, password, displayName: name, emailVerified: true })
      await request(`${base}/accounts:update`, { localId: res.localId, customAttributes: JSON.stringify({ mustChangePassword: true }) })
      return res.localId
    },
    remove: uid => request(`${base}/accounts:delete`, { localId: uid }),
  }
}
async function identityRequest(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${accessToken()}`, 'content-type': 'application/json', 'x-goog-user-project': PROJECT_ID }, body: JSON.stringify(body) })
  if (!res.ok) throw new Error(`${url} -> ${res.status} ${await res.text()}`)
  return res.json()
}

const doc = path => `projects/${PROJECT_ID}/databases/(default)/documents/${path}`

// One account, same order and rollback as adminCreateUser.
export async function createAccount(person, password, { client, identity }) {
  const usernamePath = `usernames/${person.username}`
  await client.commit([{ ...setWrite(usernamePath, { email: person.email }), currentDocument: { exists: false } }])
  let uid = ''
  try {
    uid = await identity.create({ email: person.email, name: person.name, password })
    await client.commit([setWrite(usernamePath, { email: person.email, uid }), setWrite(`allowlist/${person.email}`, { role: person.role, email: person.email, username: person.username })])
    return uid
  } catch (error) {
    await client.commit([{ delete: doc(usernamePath) }]).catch(() => undefined)
    if (uid) await identity.remove(uid).catch(() => undefined)
    throw error
  }
}

// Existing Auth account: no Auth or password change; create-only writes (exists:false) so nothing already there is overwritten.
export async function repairAccount({ person, uid, add }, { client }) {
  const writes = []
  if (add.username) writes.push({ ...setWrite(`usernames/${person.username}`, { email: person.email, uid }), currentDocument: { exists: false } })
  if (add.allowlist) writes.push({ ...setWrite(`allowlist/${person.email}`, { role: person.role, email: person.email, username: person.username }), currentDocument: { exists: false } })
  if (writes.length) await client.commit(writes)
}

const comparable = path => (process.platform === 'win32' ? path.toLowerCase() : path)

export function checkPasswordsFile(path) {
  if (!path) throw new Error('--apply needs --passwords-file=<absolute path outside the repo>')
  const full = resolve(path)
  const rel = relative(comparable(REPO_ROOT), comparable(full))
  // '..secrets' is a folder inside the repo; only '..' itself or '..' + separator leaves it.
  const outside = rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)
  if (!outside) throw new Error('--passwords-file must be outside the repo')
  return full
}

// Error text may echo request bodies: drop the password and any long token, keep ALL_CAPS Identity Toolkit codes.
export const scrubError = (error, secret = '') => {
  let text = String(error?.message ?? error)
  if (secret) text = text.split(secret).join('[redacted]')
  return text.replace(/[A-Za-z0-9+/=_.-]{8,}/g, token => (/^[A-Z][A-Z_]+$/.test(token) ? token : '[redacted]')).slice(0, 200)
}

async function gather(client, identity) {
  const [usernames, allowlist, access, hr] = await Promise.all([client.list('usernames'), client.list('allowlist'), client.get('shared_documents/access'), client.list('hr_employees', ['email', 'name', 'crmName'])])
  const accessEmails = new Set((access?.doc?.users ?? []).map(user => String(user?.email).toLowerCase()))
  return { access, existing: { authUsers: await identity.lookup(STAFF.map(person => person.email)), usernames: new Map(usernames.map(item => [item.id, String(item.data.email ?? '')])), allowlist: new Set(allowlist.map(item => item.id)), accessEmails, hrEmployees: hr.map(item => ({ id: item.id, ...item.data })) } }
}

export async function run(argv, { client = createClient(), identity = identityClient(), verify = verifyBackup, password = tempPassword } = {}) {
  const passwordsArg = argv.find(arg => arg.startsWith('--passwords-file='))
  const args = parseArgs(argv.filter(arg => arg !== passwordsArg))
  const { access, existing } = await gather(client, identity)
  const plan = planStaff(STAFF, existing)
  const report = { id: ID, mode: args.apply ? 'apply' : 'dry-run', wouldCreate: plan.toCreate.map(p => p.username), skipped: plan.skipped, accessEntriesToAdd: plan.accessAdds.map(p => p.email), wouldRepair: plan.repairs.map(item => ({ username: item.person.username, adds: Object.entries(item.add).filter(([, on]) => on).map(([part]) => part) })), hrLinks: plan.hrLinks, created: [], repaired: [], failed: [] }
  if (!args.apply) return { report, file: writeReport(ID, report), applied: false }
  const passwordsFile = checkPasswordsFile(passwordsArg?.slice('--passwords-file='.length))
  verify(args.backup)
  if (!shouldRun(await readMarker(client, ID), args.force)) return { report: { ...report, note: 'already applied (marker); use --force' }, file: writeReport(ID, { ...report, note: 'already applied' }), applied: false }
  mkdirSync(dirname(passwordsFile), { recursive: true })
  for (const person of plan.toCreate) {
    const secret = password()
    appendFileSync(passwordsFile, `${person.username}\t${person.email}\t${secret}\n`, { mode: 0o600 })
    try {
      await createAccount(person, secret, { client, identity })
      report.created.push(person.username)
    } catch (error) {
      report.failed.push({ username: person.username, error: scrubError(error, secret) })
    }
  }
  for (const item of plan.repairs) {
    try {
      await repairAccount(item, { client })
      report.repaired.push({ username: item.person.username, added: Object.entries(item.add).filter(([, on]) => on).map(([part]) => part) })
    } catch (error) {
      report.failed.push({ username: item.person.username, error: scrubError(error) })
    }
  }
  const added = plan.accessAdds.filter(person => report.created.includes(person.username) || report.repaired.some(item => item.username === person.username))
  if (added.length) await client.commit([setWrite('shared_documents/access', { doc: addAccessUsers(access, added), updatedAt: new Date().toISOString() })])
  if (!report.failed.length) await writeMarker(client, ID, { backup: args.backup, created: report.created })
  return { report, file: writeReport(ID, report), applied: true }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { report, file, applied } = await run(process.argv.slice(2))
  console.log(`mode: ${report.mode} applied: ${applied}`)
  console.log(`would create/created: ${report.wouldCreate.length}/${report.created.length}, would repair/repaired: ${report.wouldRepair.length}/${report.repaired.length}, skipped: ${report.skipped.length}, failed: ${report.failed.length}`)
  console.log(`report: ${file}`)
}
