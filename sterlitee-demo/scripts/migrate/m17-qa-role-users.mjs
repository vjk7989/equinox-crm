// M17: one QA login per role (for walkthrough videos) plus a little clearly-labelled QA TEST data for QA Executive.
// Dry-run by default; --apply --backup=gs://... creates. --disable deactivates the six logins and archives the QA TEST records.
// --enable=admin,hr [--apply --backup=gs://...] re-activates only those QA logins (users + Auth); QA TEST records stay archived.
//  - logins mirror m-staff-accounts (usernames/, allowlist/, Auth, access-doc user) but start Active with NO forced password change
//  - passwords go only to the passwords file (outside the repo) and are never printed or reported
//  - the QA people must not appear in any lead-assignment list: the plan scans the settings docs and apply refuses if they do
//  - leads are never deleted: --disable archives them; visits and tasks are Cancelled
import { appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient, parseArgs, PROJECT_ID, readMarker, runMigration, setWrite, shouldRun, toFields, verifyBackup, writeMarker, writeReport, accessToken } from './lib.mjs'
import { checkPasswordsFile, createAccount, identityClient, planStaff, scrubError, tempPassword } from './m-staff-accounts.mjs'
import { disableAccounts, enableAccounts } from './m11-test-data.mjs'

export const ID = 'm17-qa-role-users'
export const BY = 'system:m17'
export const PASSWORDS_FILE = 'C:/Users/vijay/AppData/Local/Temp/claude/2d2d8042ff180cd4/6e636312-7311-4315-b134-b2a2872dedaf/scratchpad/qa-role-logins.txt'
const ROLES = [['admin', 'Admin'], ['manager', 'Manager'], ['executive', 'Executive'], ['accounts', 'Accounts'], ['hr', 'HR'], ['gre-desk', 'GRE Desk']]
export const QA_USERS = ROLES.map(([role, label]) => ({ name: `QA ${label}`, username: `qa-${role}`, email: `qa-${role}@sterlitee.com`, role }))
const EXEC = QA_USERS.find(person => person.role === 'executive')
// Every doc that can hold an assignee list or the weighted pool (crm_settings: website/meta/googleAds assignees + assignment weights).
export const ROTATION_DOCS = ['shared_documents/crm_settings', 'integrations/googleAds', 'integrations/website', 'integrations/meta']
const LEAD_STATUS = 'pre-fresh'
const PROJECT = 'Sterlitee Regal Park'
const lower = value => String(value ?? '').trim().toLowerCase()
const doc = path => `projects/${PROJECT_ID}/databases/(default)/documents/${path}`
const patch = (path, data) => ({ update: { name: doc(path), fields: toFields(data) }, updateMask: { fieldPaths: Object.keys(data) } })
const createOnly = (path, data) => ({ ...setWrite(path, data), currentDocument: { exists: false } })
const refuse = reason => { throw new Error(`m17 refuses: ${reason}`) }

// Any string (or object key) in the given docs equal to a QA name, username or email is a rotation hit.
export function rotationHits(docs, people = QA_USERS) {
  const needles = new Set(people.flatMap(person => [person.name, person.username, person.email]).map(lower))
  const hits = []
  const walk = (value, where) => {
    if (typeof value === 'string') { if (needles.has(lower(value))) hits.push(where) }
    else if (Array.isArray(value)) value.forEach((item, i) => walk(item, `${where}[${i}]`))
    else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { if (needles.has(lower(key))) hits.push(`${where}.${key}`); walk(item, `${where}.${key}`) }
  }
  for (const [name, data] of Object.entries(docs)) if (data) walk(data, name)
  return hits
}

export function seedRecords(now = new Date()) {
  const visitAt = new Date(now.getTime() + 2 * 86_400_000)
  visitAt.setUTCHours(5, 30, 0, 0)
  const taskStart = new Date(now.getTime() + 86_400_000)
  taskStart.setUTCHours(5, 0, 0, 0)
  const owner = { exec: EXEC.name, execEmail: EXEC.email, project: PROJECT, qaTest: true }
  const leads = [1, 2, 3].map(n => ({ id: `L-QA-${n}`, data: { id: `L-QA-${n}`, name: `QA TEST Lead ${n}`, phone: `9000000000${n}`, phoneKey: `000000000${n}`, email: '', source: 'Website', budget: 0, status: LEAD_STATUS, notes: 'QA TEST: walkthrough data', created: now, ...owner } }))
  const visits = [{ id: 'V-QA-1', data: { id: 'V-QA-1', leadId: 'L-QA-1', lead: 'QA TEST Lead 1', when: visitAt.toISOString(), status: 'Scheduled', feedback: '', notes: 'QA TEST visit', created: now, ...owner } }]
  const tasks = [{ id: 'T-QA-1', data: { title: 'QA TEST task: call QA TEST Lead 1', kind: 'call', leadId: 'L-QA-1', lead: 'QA TEST Lead 1', start: taskStart.toISOString(), end: new Date(taskStart.getTime() + 15 * 60_000).toISOString(), status: 'Open', notes: 'QA TEST task', created: now, ...owner } }]
  return { leads, visits, tasks }
}

// Pure: what the create run would do. existing = { authUsers, usernames, allowlist, accessEmails, leadIds, visitIds, taskIds, rotationDocs }.
export function planCreate(existing, now = new Date()) {
  const plan = planStaff(QA_USERS, { ...existing, hrEmployees: [] })
  // Partly-present accounts are not repaired here: fail safe and let a human look.
  const skipped = [...plan.skipped, ...plan.repairs.map(({ person, add }) => ({ username: person.username, email: person.email, reasons: [`partly present, needs manual repair (missing: ${Object.entries(add).filter(([, on]) => on).map(([part]) => part).join(', ')})`] }))]
  const seed = seedRecords(now)
  const fresh = (items, ids) => items.filter(item => !ids.has(item.id))
  const rotation = { checked: ROTATION_DOCS.filter(name => existing.rotationDocs[name]), found: rotationHits(existing.rotationDocs) }
  return { toCreate: plan.toCreate, skipped, seed: { leads: fresh(seed.leads, existing.leadIds), visits: fresh(seed.visits, existing.visitIds), tasks: fresh(seed.tasks, existing.taskIds) }, rotation }
}

export function accessWrites(accessDoc, created, now = new Date()) {
  const iso = now.toISOString()
  const base = accessDoc?.doc ?? refuse('access document not found')
  const users = Array.isArray(base.users) ? [...base.users] : refuse('access users missing')
  for (const person of created) if (!users.some(user => lower(user?.email) === person.email)) users.push({ name: person.name, email: person.email, roleId: person.role, status: 'Active', qaTest: true })
  return [
    patch('shared_documents/access', { doc: { ...base, users }, updatedAt: iso, updatedBy: BY }),
    ...created.map(person => patch(`allowlist/${person.email}`, { qaTest: true })),
  ]
}

// Pure: --disable. Users become Deactivated (only entries flagged qaTest), QA TEST records are archived/cancelled, nothing is deleted.
export function planDisable({ access, leads, visits, tasks }, now = new Date()) {
  const iso = now.toISOString()
  const base = access?.doc ?? refuse('access document not found')
  const users = Array.isArray(base.users) ? base.users : refuse('access users missing')
  const report = { users: [], leads: [], visits: [], tasks: [] }
  const writes = []
  const emails = new Set(QA_USERS.map(person => person.email))
  const nextUsers = users.map(user => {
    if (!emails.has(lower(user?.email))) return user
    if (user.qaTest !== true) refuse(`access user ${user.email} is not flagged qaTest`)
    report.users.push({ email: user.email, from: user.status, to: 'Deactivated' })
    return { ...user, status: 'Deactivated' }
  })
  if (report.users.some(item => item.from !== 'Deactivated')) writes.push(patch('shared_documents/access', { doc: { ...base, users: nextUsers }, updatedAt: iso, updatedBy: BY }))
  const qaLeads = leads.filter(item => item.data.qaTest === true)
  for (const lead of qaLeads) {
    if (!/QA TEST/.test(String(lead.data.name))) refuse(`lead ${lead.id} is flagged qaTest but not named QA TEST`)
    if (lead.data.archived === true) continue
    report.leads.push(lead.id)
    writes.push(patch(`crm_leads/${lead.id}`, { archived: true, archivedAt: iso, archivedBy: BY, updatedBy: BY }))
  }
  const leadIds = new Set(qaLeads.map(item => item.id))
  // Tasks created by status triggers carry the lead id but no qaTest flag.
  const cancel = (items, key, belongs) => {
    for (const item of items.filter(row => belongs(row.data) && !['cancelled', 'done'].includes(lower(row.data.status)))) {
      report[key].push(item.id)
      writes.push(patch(`${key === 'visits' ? 'crm_visits' : 'crm_tasks'}/${item.id}`, { status: 'Cancelled', updatedBy: BY }))
    }
  }
  cancel(visits, 'visits', data => data.qaTest === true || leadIds.has(data.leadId))
  cancel(tasks, 'tasks', data => data.qaTest === true || leadIds.has(data.leadId))
  return { report, writes, authDisable: QA_USERS.map(person => person.email) }
}

async function identityRequest(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${accessToken()}`, 'content-type': 'application/json', 'x-goog-user-project': PROJECT_ID }, body: JSON.stringify(body) })
  if (!res.ok) throw new Error(`${url} -> ${res.status} ${await res.text()}`)
  return res.json()
}

// Same as identityClient, but create() leaves out the mustChangePassword claim so automated sign-in works.
export function qaIdentity(request = identityRequest) {
  const base = identityClient(request)
  return { ...base, async create({ email, name, password }) { return (await request(`https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts`, { email, password, displayName: name, emailVerified: true })).localId } }
}

async function gather(client, identity) {
  const [usernames, allowlist, access, leads, visits, tasks, ...rotation] = await Promise.all([
    client.list('usernames'), client.list('allowlist'), client.get('shared_documents/access'),
    client.list('crm_leads', ['name']), client.list('crm_visits', ['leadId']), client.list('crm_tasks', ['leadId']), ...ROTATION_DOCS.map(path => client.get(path)),
  ])
  const ids = items => new Set(items.map(item => item.id))
  return { access, existing: {
    authUsers: await identity.lookup(QA_USERS.map(person => person.email)),
    usernames: new Map(usernames.map(item => [item.id, String(item.data.email ?? '')])), allowlist: ids(allowlist),
    accessEmails: new Set((access?.doc?.users ?? []).map(user => lower(user?.email))),
    leadIds: ids(leads), visitIds: ids(visits), taskIds: ids(tasks), rotationDocs: Object.fromEntries(ROTATION_DOCS.map((path, i) => [path, rotation[i]])),
  } }
}

export async function run(argv, { client = createClient(), identity = qaIdentity(), verify = verifyBackup, password = tempPassword, passwordsFile = PASSWORDS_FILE, now = new Date() } = {}) {
  const args = parseArgs(argv)
  const { access, existing } = await gather(client, identity)
  const plan = planCreate(existing, now)
  const report = {
    id: ID, mode: args.apply ? 'apply' : 'dry-run',
    users: [...plan.toCreate.map(p => ({ username: p.username, email: p.email, role: p.role, action: 'create' })), ...plan.skipped.map(item => ({ ...item, action: 'skip' }))],
    rotation: plan.rotation, seed: { leads: plan.seed.leads.map(i => i.id), visits: plan.seed.visits.map(i => i.id), tasks: plan.seed.tasks.map(i => i.id) },
    created: [], failed: [],
  }
  if (!args.apply) return { report, file: writeReport(ID, report), applied: false }
  if (plan.rotation.found.length) refuse(`QA users found in assignment data: ${plan.rotation.found.join(', ')}`)
  const file = checkPasswordsFile(passwordsFile)
  verify(args.backup)
  if (!shouldRun(await readMarker(client, ID), args.force)) return { report: { ...report, note: 'already applied (marker); use --force' }, file: writeReport(ID, { ...report, note: 'already applied' }), applied: false }
  mkdirSync(dirname(file), { recursive: true })
  if (!existsSync(file)) appendFileSync(file, 'username\temail\trole\tpassword\n', { mode: 0o600 })
  for (const person of plan.toCreate) {
    const secret = password()
    appendFileSync(file, `${person.username}\t${person.email}\t${person.role}\t${secret}\n`, { mode: 0o600 })
    try {
      await createAccount(person, secret, { client, identity })
      report.created.push(person.username)
    } catch (error) {
      report.failed.push({ username: person.username, error: scrubError(error, secret) })
    }
  }
  const people = plan.toCreate.filter(person => report.created.includes(person.username))
  const seed = report.failed.some(item => item.username === EXEC.username) ? [] : [...plan.seed.leads, ...plan.seed.visits, ...plan.seed.tasks]
  const collections = { L: 'crm_leads', V: 'crm_visits', T: 'crm_tasks' }
  const writes = [...(people.length ? accessWrites(access, people, now) : []), ...seed.map(item => createOnly(`${collections[item.id[0]]}/${item.id}`, item.data))]
  if (writes.length) await client.commit(writes)
  if (!report.failed.length) await writeMarker(client, ID, { backup: args.backup, created: report.created })
  return { report, file: writeReport(ID, report), applied: true }
}

async function disable(argv) {
  let emails = []
  const result = await runMigration(`${ID}-disable`, argv, async client => {
    const [access, leads, visits, tasks] = await Promise.all([client.get('shared_documents/access'), client.list('crm_leads', ['name', 'archived', 'qaTest']), client.list('crm_visits', ['leadId', 'status', 'qaTest']), client.list('crm_tasks', ['leadId', 'status', 'qaTest'])])
    const plan = planDisable({ access, leads, visits, tasks })
    emails = plan.authDisable
    return plan
  }, { client: createClient() })
  if (result.applied) {
    try { result.report.authDisabled = await disableAccounts(emails) } catch (error) {
      console.error(`Firestore changes are committed but the Auth disable failed (${error.message}). Re-run with --disable --force to retry.`)
      process.exitCode = 1
    }
  }
  console.log(`mode: ${result.report.mode} writes: ${result.report.writeCount} applied: ${result.applied}`)
  console.log(`users: ${result.report.users.length} leads: ${result.report.leads.length} visits: ${result.report.visits.length} tasks: ${result.report.tasks.length}`)
  console.log(`report: ${result.file}`)
}

export function parseRoles(list) {
  const roles = String(list ?? '').split(',').map(item => item.trim()).filter(Boolean)
  if (!roles.length) refuse('--enable needs a comma list of role ids')
  const unknown = roles.filter(role => !ROLES.some(([id]) => id === role))
  if (unknown.length) refuse(`unknown role id(s): ${unknown.join(', ')}`)
  return [...new Set(roles)]
}

// Pure: --enable=<roles>. Only qaTest entries with the matching QA email become Active; QA TEST records stay archived.
export function planEnable({ access }, roles, now = new Date()) {
  const base = access?.doc ?? refuse('access document not found')
  const users = Array.isArray(base.users) ? base.users : refuse('access users missing')
  const emails = new Set(QA_USERS.filter(person => roles.includes(person.role)).map(person => person.email))
  const report = { users: [] }
  const nextUsers = users.map(user => {
    if (user?.qaTest !== true || !emails.has(lower(user.email))) return user
    report.users.push({ email: user.email, from: user.status, to: 'Active' })
    return user.status === 'Active' ? user : { ...user, status: 'Active' }
  })
  const writes = report.users.some(item => item.from !== 'Active') ? [patch('shared_documents/access', { doc: { ...base, users: nextUsers }, updatedAt: now.toISOString(), updatedBy: BY })] : []
  return { report, writes, authEnable: report.users.map(item => lower(item.email)) }
}

export async function enable(argv, deps = {}) {
  const arg = argv.find(item => item.startsWith('--enable='))
  const roles = parseRoles(arg?.slice('--enable='.length))
  let emails = []
  const result = await runMigration(`${ID}-enable-${roles.join('-')}`, argv.filter(item => item !== arg), async client => {
    const plan = planEnable({ access: await client.get('shared_documents/access') }, roles)
    emails = plan.authEnable
    return plan
  }, { client: deps.client ?? createClient(), run: deps.run })
  if (result.applied) {
    try { result.report.authEnabled = await (deps.enableAccounts ?? enableAccounts)(emails) } catch (error) {
      console.error(`Firestore changes are committed but the Auth enable failed (${error.message}). Re-run with --force to retry.`)
      process.exitCode = 1
    }
  }
  return result
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2)
  if (argv.some(arg => arg.startsWith('--enable='))) {
    const result = await enable(argv)
    console.log(`mode: ${result.report.mode} writes: ${result.report.writeCount} applied: ${result.applied}`)
    console.log(`users: ${result.report.users.map(item => `${item.email} (${item.from} -> Active)`).join(', ') || 'none'}`)
    console.log(`report: ${result.file}`)
  } else if (argv.includes('--disable')) await disable(argv.filter(arg => arg !== '--disable'))
  else {
    const { report, file, applied } = await run(argv)
    console.log(`mode: ${report.mode} applied: ${applied}`)
    console.log(`would create/created: ${report.users.filter(u => u.action === 'create').length}/${report.created.length}, skipped: ${report.users.filter(u => u.action === 'skip').length}, failed: ${report.failed.length}`)
    console.log(`seed: leads ${report.seed.leads.length}, visits ${report.seed.visits.length}, tasks ${report.seed.tasks.length}`)
    console.log(`rotation: checked ${report.rotation.checked.length} docs [${report.rotation.checked.join(', ')}], QA users found: ${report.rotation.found.length}`)
    console.log(`report: ${file}`)
  }
}
