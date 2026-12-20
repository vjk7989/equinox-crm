// M11: clears Sterlitee's test data. Dry-run by default; --apply --backup=gs://... writes (see lib.mjs).
//  - lead L-WS-47fe0f0723 is archived (never deleted), its Scheduled visit V-WS-8865425926 and any Open task are Cancelled
//  - deal D-243080b2c06b is archived (and dropped from shared_documents/deals.added)
//  - access user idx 0 (the demo login) -> Deactivated and its Auth account disabled
//  - the empty "demo" role is removed from the access document (its definition is in the report as the backup)
//  - --qa (run after the UX round ships): QA user idx 9 -> Deactivated and Auth disabled
// Refuses (throws) when a target is missing or no longer looks like test data. Reports hold ids and indexes only, no personal data.
import { pathToFileURL } from 'node:url'
import { accessToken, createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm11-test-data'
export const BY = 'system:m11'
export const LEAD_ID = 'L-WS-47fe0f0723'
export const VISIT_ID = 'V-WS-8865425926'
export const DEAL_ID = 'D-243080b2c06b'
export const DEMO_USER_IDX = 0
export const QA_USER_IDX = 9
const text = value => (typeof value === 'string' ? value.trim() : '')
const lower = value => text(value).toLowerCase()

const patch = (path, data) => ({
  update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) },
  updateMask: { fieldPaths: Object.keys(data) },
})

const refuse = reason => { throw new Error(`m11 refuses: ${reason}`) }

export function buildPlan({ leads, visits, tasks, deals, access, dealsDoc }, { qa = false } = {}, now = new Date()) {
  const writes = []
  const authDisable = []
  const report = { lead: {}, visit: {}, tasks: [], deal: {}, users: [], role: {}, qa }
  const iso = now.toISOString()

  const lead = leads.find(item => item.id === LEAD_ID) ?? refuse(`lead ${LEAD_ID} not found`)
  if (!/test/i.test(text(lead.data.name))) refuse(`lead ${LEAD_ID} no longer looks like test data`)
  if (lead.data.archived === true) report.lead = { id: LEAD_ID, already: true }
  else {
    report.lead = { id: LEAD_ID, archive: true }
    writes.push(patch(`crm_leads/${LEAD_ID}`, { archived: true, archivedAt: iso, archivedBy: BY, updatedBy: BY }))
  }

  const visit = visits.find(item => item.id === VISIT_ID) ?? refuse(`visit ${VISIT_ID} not found`)
  if (visit.data.leadId !== LEAD_ID) refuse(`visit ${VISIT_ID} does not belong to ${LEAD_ID}`)
  if (lower(visit.data.status) === 'cancelled') report.visit = { id: VISIT_ID, already: true }
  else {
    report.visit = { id: VISIT_ID, from: visit.data.status, to: 'Cancelled' }
    writes.push(patch(`crm_visits/${VISIT_ID}`, { status: 'Cancelled', notes: 'Cancelled: test data (m11)', updatedBy: BY }))
  }

  for (const task of tasks.filter(item => item.data.leadId === LEAD_ID && lower(item.data.status) === 'open')) {
    report.tasks.push(task.id)
    writes.push(patch(`crm_tasks/${task.id}`, { status: 'Cancelled', updatedBy: BY }))
  }

  const deal = deals.find(item => item.id === DEAL_ID) ?? refuse(`deal ${DEAL_ID} not found`)
  if (!/demo/i.test(text(deal.data.customer))) refuse(`deal ${DEAL_ID} no longer looks like test data`)
  if (deal.data.archived === true) report.deal = { id: DEAL_ID, already: true }
  else {
    report.deal = { id: DEAL_ID, archive: true, stage: deal.data.stage }
    writes.push(patch(`crm_deals/${DEAL_ID}`, { archived: true, archivedAt: iso, archivedBy: BY, updatedBy: BY }))
  }
  const added = Array.isArray(dealsDoc?.doc?.added) ? dealsDoc.doc.added : []
  if (added.some(row => String(row?.id) === DEAL_ID)) {
    report.deal.droppedFromAdded = true
    writes.push(patch('shared_documents/deals', { doc: { ...dealsDoc.doc, added: added.filter(row => String(row?.id) !== DEAL_ID) }, updatedAt: iso, updatedBy: BY }))
  }

  const doc = access?.doc ?? refuse('access document not found')
  const users = Array.isArray(doc.users) ? doc.users : refuse('access users missing')
  const targets = [[DEMO_USER_IDX, /demo/i, 'demo']]
  if (qa) targets.push([QA_USER_IDX, /qa/i, 'qa'])
  let nextUsers = users
  for (const [idx, pattern, label] of targets) {
    const user = users[idx]
    if (!user || !pattern.test(`${user.name} ${user.email}`)) refuse(`access user ${idx} no longer looks like the ${label} account`)
    // Disabling an Auth account is idempotent, so an already Deactivated user is queued too: that is how a failed Auth step is retried.
    authDisable.push(lower(user.email))
    if (lower(user.status) === 'deactivated') { report.users.push({ idx, label, already: true, authDisable: true }); continue }
    report.users.push({ idx, label, from: user.status, to: 'Deactivated', authDisable: true })
    nextUsers = nextUsers.map((item, i) => (i === idx ? { ...item, status: 'Deactivated' } : item))
  }

  const roles = Array.isArray(doc.roles) ? doc.roles : []
  const demoRoles = roles.filter(role => /^demo$/i.test(text(role?.label)))
  let nextRoles = roles
  if (demoRoles.length > 1) refuse('more than one demo role')
  if (demoRoles.length === 1) {
    const [role] = demoRoles
    const used = users.filter(user => user.roleId === role.id).length + Object.values(doc.overrides ?? {}).filter(item => item?.roleId === role.id).length
    if (used) refuse(`demo role ${role.id} is in use by ${used} user(s)`)
    report.role = { id: role.id, delete: true, backup: role }
    nextRoles = roles.filter(item => item !== role)
  } else report.role = { none: true }

  if (nextUsers !== users || nextRoles !== roles) {
    writes.push(patch('shared_documents/access', { doc: { ...doc, users: nextUsers, roles: nextRoles }, updatedAt: iso, updatedBy: BY }))
  }
  return { report, writes, authDisable }
}

/** Emails of the demo (and with qa, the QA) login, with the same test-data checks as buildPlan. For --auth-only. */
export function authTargets(access, { qa = false } = {}) {
  const users = Array.isArray(access?.doc?.users) ? access.doc.users : refuse('access users missing')
  const wanted = [[DEMO_USER_IDX, /demo/i, 'demo'], ...(qa ? [[QA_USER_IDX, /qa/i, 'qa']] : [])]
  return wanted.map(([idx, pattern, label]) => {
    const user = users[idx]
    if (!user || !pattern.test(`${user.name} ${user.email}`)) refuse(`access user ${idx} no longer looks like the ${label} account`)
    return lower(user.email)
  })
}

// --- Auth: disable accounts (REST, gcloud token) ---
export async function disableAccounts(emails, request = identityRequest) {
  if (!emails.length) return 0
  const base = `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}`
  const found = await request(`${base}/accounts:lookup`, { email: emails })
  let count = 0
  for (const user of found.users ?? []) { await request(`${base}/accounts:update`, { localId: user.localId, disableUser: true }); count += 1 }
  return count
}
export async function enableAccounts(emails, request = identityRequest) {
  if (!emails.length) return 0
  const base = `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}`
  const found = await request(`${base}/accounts:lookup`, { email: emails })
  let count = 0
  for (const user of found.users ?? []) { await request(`${base}/accounts:update`, { localId: user.localId, disableUser: false }); count += 1 }
  return count
}
async function identityRequest(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${accessToken()}`, 'content-type': 'application/json', 'x-goog-user-project': PROJECT_ID }, body: JSON.stringify(body) })
  if (!res.ok) throw new Error(`${url} -> ${res.status}`)
  return res.json()
}

async function main(argv) {
  const qa = argv.includes('--qa')
  // Retry for a failed Auth step: no marker, no Firestore write, only disables the login(s).
  if (argv.includes('--auth-only')) {
    const disabled = await disableAccounts(authTargets(await createClient().get('shared_documents/access'), { qa }))
    console.log(`auth-only: disabled ${disabled} account(s)`)
    return
  }
  let disable = []
  const result = await runMigration(ID, argv.filter(arg => arg !== '--qa'), async client => {
    const [leads, visits, tasks, deals, access, dealsDoc] = await Promise.all([
      client.list('crm_leads', ['name', 'archived']), client.list('crm_visits', ['leadId', 'status']), client.list('crm_tasks', ['leadId', 'status']), client.list('crm_deals', ['customer', 'archived', 'stage']),
      client.get('shared_documents/access'), client.get('shared_documents/deals'),
    ])
    const plan = buildPlan({ leads, visits, tasks, deals, access, dealsDoc }, { qa })
    disable = plan.authDisable
    return plan
  }, { client: createClient() })
  const { report } = result
  if (result.applied) {
    try { report.authDisabled = await disableAccounts(disable) } catch (error) {
      console.error(`Firestore changes are committed but the Auth disable failed (${error.message}). Retry with: node scripts/migrate/m11-test-data.mjs --auth-only${qa ? ' --qa' : ''}`)
      process.exitCode = 1
    }
  }
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`lead: ${JSON.stringify(report.lead)} visit: ${JSON.stringify(report.visit)} tasks: ${report.tasks.length} deal: ${JSON.stringify(report.deal)}`)
  console.log(`users: ${JSON.stringify(report.users)} role: ${JSON.stringify({ ...report.role, backup: undefined })}${result.applied ? ` authDisabled: ${report.authDisabled}` : ''}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
