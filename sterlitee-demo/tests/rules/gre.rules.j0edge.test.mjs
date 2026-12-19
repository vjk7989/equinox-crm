import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { addDoc, collection, deleteDoc, doc, getDoc, getDocs, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// J0.1 edges: the gre-desk role reads and writes no CRM, HR or shared data; staff access is unchanged; gre_* is server-only.
const RULES = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8')
const DESK = 'desk@example.com'
const ADMIN = 'boss@example.com'
const MGR = 'mgr@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const ACC = 'acc@example.com'
const HR = 'hr@example.com'
const OWNER = 'info@sterlitee.com'
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const seed = fn => env.withSecurityRulesDisabled(async ctx => fn(ctx.firestore()))
const settings = permissions => seed(db => setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions } }))

const DOCS = {
  'shared_documents/access': { doc: { users: [] } },
  'shared_documents/crm_settings': { doc: {} },
  'shared_documents/dashboard_summary': { doc: {} },
  'shared_documents/leads': { doc: [] },
  'shared_documents/tasks': { doc: [] },
  'shared_documents/rates': { doc: {} },
  'shared_documents/hr_settings': { doc: {} },
  'shared_documents/lead_settings': { doc: {} },
  'crm_leads/l1': { name: 'A', phone: '9876543210', execEmail: EXEC },
  'crm_leads/ldesk': { name: 'Mine?', execEmail: DESK },
  'crm_deals/d1': { execEmail: EXEC },
  'crm_deals/d1/negotiations/r1': { price: 1 },
  'crm_visits/v1': { leadId: 'l1', execEmail: EXEC },
  'crm_visits/vdesk': { leadId: 'l1', execEmail: DESK },
  'crm_tasks/t1': { execEmail: EXEC },
  'crm_payments/p1': { execEmail: EXEC },
  'crm_units/u1': { unitNo: 'U1', plotArea: 1 },
  'crm_calls/c1': { execEmail: EXEC },
  'crm_calls/cdesk': { execEmail: DESK },
  'approvals/a1': { requestedBy: EXEC, approverEmails: [], approverRoles: ['gre-desk'] },
  'unit_events/e1': { x: 1 },
  'price_history/h1': { x: 1 },
  'cost_sheets/s1': { x: 1 },
  'lead_activities/a1': { leadId: 'l1', author_email: EXEC },
  'lead_activities/adesk': { leadId: 'l1', author_email: DESK },
  'gre_checkins/c1': { execEmail: EXEC, deskEmail: DESK },
  'gre_checkins/cdesk': { execEmail: DESK, deskEmail: DESK },
  'crm_channel_partners/p1': { name: 'P' },
  'gre_counters/direct': { next: 1 },
  'gre_requests/r1': { entryId: 'c1' },
  'hr_employees/e1': { email: EXEC },
  'hr_private/e1': { pan: 'x' },
  'hr_candidates/k1': { name: 'K' },
  'hr_notices/n1': { title: 'N' },
  'hr_kpis/k1': { x: 1 },
  'hr_kpi_actuals/k1': { empId: 'e1' },
  'hr_payroll_runs/r1': { x: 1 },
  'hr_payslips/s1': { email: EXEC, released: true },
  'hr_attendance/a1': { email: EXEC, empId: 'e1' },
  'hr_letters/l1': { email: EXEC },
  'hr_assets/a1': { email: EXEC },
  'hr_audit/a1': { byEmail: EXEC },
  'hr_appraisals/a1': { email: EXEC, status: 'self' },
  'hr_celebrations/c1': { x: 1 },
  'hr_requests/q1': { employeeEmail: EXEC, approverEmails: [], approverRoles: [] },
  'questionnaire_responses/q1': { x: 1 },
  'integrations/meta': { token: 'x' },
  'integrations/mcube': { key: 'x' },
  'usernames/desk': { email: DESK },
  'migrations/m1': { x: 1 },
  'calendar_sync/c1': { x: 1 },
  'activity_log/a1': { email: EXEC },
  'notifications/nother': { toEmail: EXEC },
  'notifications/nmine': { toEmail: DESK, read: false },
}

beforeAll(async () => { env = await initializeTestEnvironment({ projectId: 'demo-regal-park-gre-j0', firestore: { rules: RULES } }) })
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await seed(async db => {
    for (const [e, role] of [[DESK, 'gre-desk'], [ADMIN, 'admin'], [MGR, 'manager'], [EXEC, 'executive'], [EXEC2, 'executive'], [ACC, 'accounts'], [HR, 'hr']]) await setDoc(doc(db, `allowlist/${e}`), { role, name: role })
    for (const [path, data] of Object.entries(DOCS)) await setDoc(doc(db, path), data)
  })
})

const DENIED_READS = Object.keys(DOCS).filter(path => path !== 'notifications/nmine')

describe('gre-desk reads nothing but its own allowlist doc and notifications', () => {
  for (const path of DENIED_READS) it(`cannot read ${path}`, async () => { await assertFails(getDoc(doc(as(DESK), path))) })
  for (const name of ['crm_leads', 'crm_visits', 'crm_deals', 'crm_tasks', 'crm_units', 'lead_activities', 'gre_checkins', 'crm_channel_partners', 'hr_employees', 'hr_notices', 'hr_kpis', 'crm_calls', 'shared_documents'])
    it(`cannot list ${name}`, async () => { await assertFails(getDocs(collection(as(DESK), name))) })
  it('cannot list rows filtered to itself either', async () => {
    await assertFails(getDocs(query(collection(as(DESK), 'crm_leads'), where('execEmail', '==', DESK))))
    await assertFails(getDocs(query(collection(as(DESK), 'gre_checkins'), where('deskEmail', '==', DESK))))
    await assertFails(getDocs(query(collection(as(DESK), 'crm_calls'), where('execEmail', '==', DESK))))
  })
  it('reads its own allowlist doc and its own notifications only', async () => {
    await assertSucceeds(getDoc(doc(as(DESK), `allowlist/${DESK}`)))
    await assertFails(getDoc(doc(as(DESK), `allowlist/${EXEC}`)))
    await assertSucceeds(getDoc(doc(as(DESK), 'notifications/nmine')))
    await assertSucceeds(updateDoc(doc(as(DESK), 'notifications/nmine'), { read: true }))
    await assertFails(getDoc(doc(as(DESK), 'notifications/nother')))
  })
  it('stays denied even when the admin adds gre-desk to the CRM read roles', async () => {
    await settings({ crmReadRoles: ['admin', 'manager', 'executive', 'accounts', 'gre-desk'], ownOnlyRoles: [] })
    for (const path of ['crm_leads/l1', 'crm_visits/v1', 'crm_deals/d1', 'crm_tasks/t1', 'gre_checkins/c1', 'gre_checkins/cdesk', 'crm_channel_partners/p1', 'cost_sheets/s1'])
      await assertFails(getDoc(doc(as(DESK), path)))
  })
  it('an unauthenticated or unverified caller reads none of it', async () => {
    const anon = env.unauthenticatedContext().firestore()
    const unverified = env.authenticatedContext(EXEC, { email: EXEC, email_verified: false }).firestore()
    for (const path of ['crm_leads/l1', 'gre_checkins/c1', 'crm_channel_partners/p1', 'shared_documents/access']) {
      await assertFails(getDoc(doc(anon, path)))
      await assertFails(getDoc(doc(unverified, path)))
    }
  })
})

describe('gre-desk writes nothing in the CRM, HR or shared data', () => {
  const lead = { name: 'W', phone: '9876543210', config: '4BHK', exec: 'Desk', execEmail: DESK }
  it('cannot create leads, visits, tasks, deals, units or payments', async () => {
    const db = as(DESK)
    await assertFails(setDoc(doc(db, 'crm_leads/new'), lead))
    await assertFails(setDoc(doc(db, 'crm_visits/new'), { leadId: 'l1', execEmail: DESK }))
    await assertFails(setDoc(doc(db, 'crm_tasks/new'), { execEmail: DESK }))
    await assertFails(setDoc(doc(db, 'crm_deals/new'), { execEmail: DESK }))
    await assertFails(setDoc(doc(db, 'crm_units/u2'), { unitNo: 'U2', plotArea: 1 }))
    await assertFails(setDoc(doc(db, 'crm_payments/new'), { execEmail: DESK }))
  })
  it('cannot update or delete rows, even ones assigned to it', async () => {
    const db = as(DESK)
    await assertFails(updateDoc(doc(db, 'crm_leads/ldesk'), { name: 'X' }))
    await assertFails(updateDoc(doc(db, 'crm_visits/vdesk'), { status: 'Completed' }))
    await assertFails(deleteDoc(doc(db, 'crm_visits/vdesk')))
    await assertFails(updateDoc(doc(db, 'lead_activities/adesk'), { text: 'x' }))
    await assertFails(deleteDoc(doc(db, 'lead_activities/adesk')))
  })
  it('cannot add lead activity notes or negotiation rounds', async () => {
    await assertFails(addDoc(collection(as(DESK), 'lead_activities'), { leadId: 'l1', author_email: DESK, text: 'x' }))
    await assertFails(addDoc(collection(as(DESK), 'crm_deals/d1/negotiations'), { price: 1, discount: 0, approver: 'a', by: DESK }))
  })
  it('cannot write any shared document, including the legacy leads and tasks blobs', async () => {
    for (const id of ['access', 'crm_settings', 'leads', 'tasks', 'rates', 'lead_settings', 'hr_settings', 'anything'])
      await assertFails(setDoc(doc(as(DESK), `shared_documents/${id}`), { doc: {} }))
  })
  it('cannot write any gre_* collection or the partner register', async () => {
    const db = as(DESK)
    await assertFails(setDoc(doc(db, 'gre_checkins/new'), { execEmail: DESK, deskEmail: DESK }))
    await assertFails(updateDoc(doc(db, 'gre_checkins/cdesk'), { name: 'x' }))
    await assertFails(deleteDoc(doc(db, 'gre_checkins/cdesk')))
    await assertFails(setDoc(doc(db, 'gre_counters/direct'), { next: 99 }))
    await assertFails(setDoc(doc(db, 'gre_requests/r2'), { entryId: 'x' }))
    await assertFails(setDoc(doc(db, 'crm_channel_partners/p2'), { name: 'x' }))
  })
  it('cannot write HR data, its allowlist entry or other people’s notifications', async () => {
    const db = as(DESK)
    await assertFails(setDoc(doc(db, 'hr_employees/e2'), { email: DESK }))
    await assertFails(addDoc(collection(db, 'hr_audit'), { byEmail: DESK }))
    await assertFails(setDoc(doc(db, 'hr_notices/n1/acks/' + DESK), { at: 1, name: 'Desk' }))
    await assertFails(setDoc(doc(db, 'hr_kpi_actuals/k2'), { empId: 'e1' }))
    await assertFails(updateDoc(doc(db, `allowlist/${DESK}`), { role: 'admin' }))
    await assertFails(setDoc(doc(db, `allowlist/${EXEC2}`), { role: 'gre-desk' }))
    await assertFails(updateDoc(doc(db, 'notifications/nother'), { read: true }))
    await assertFails(updateDoc(doc(db, 'notifications/nmine'), { toEmail: EXEC }))
  })
  it('keeps what is open on purpose: login log and presence pings for itself only', async () => {
    const db = as(DESK)
    await assertSucceeds(addDoc(collection(db, 'activity_log'), { email: DESK, event: 'login' }))
    await assertFails(addDoc(collection(db, 'activity_log'), { email: EXEC, event: 'login' }))
    await assertSucceeds(setDoc(doc(db, `hr_presence/${DESK}_2026-12-19`), { email: DESK, date: '2026-12-19', firstPing: 1, lastPing: 1 }))
    await assertFails(setDoc(doc(db, `hr_presence/${EXEC}_2026-12-19`), { email: EXEC, date: '2026-12-19', firstPing: 1, lastPing: 1 }))
  })
})

describe('HR rows naming the desk account itself (not in the plan’s open-on-purpose list)', () => {
  beforeEach(async () => {
    await seed(async db => {
      await setDoc(doc(db, 'hr_attendance/ad'), { email: DESK, empId: 'e9' })
      await setDoc(doc(db, 'hr_letters/ld'), { email: DESK })
      await setDoc(doc(db, 'hr_assets/sd'), { email: DESK })
      await setDoc(doc(db, 'hr_payslips/pd'), { email: DESK, released: true })
      await setDoc(doc(db, 'hr_appraisals/rd'), { email: DESK, status: 'self' })
      await setDoc(doc(db, 'hr_requests/qd'), { employeeEmail: DESK, approverEmails: [], approverRoles: [] })
    })
  })
  for (const path of ['hr_attendance/ad', 'hr_letters/ld', 'hr_assets/sd', 'hr_payslips/pd', 'hr_appraisals/rd', 'hr_requests/qd'])
    it(`gre-desk cannot read ${path}`, async () => { await assertFails(getDoc(doc(as(DESK), path))) })
  it('an approval or HR request naming the gre-desk role is still not readable by the desk', async () => {
    await seed(db => setDoc(doc(db, 'hr_requests/qr'), { employeeEmail: EXEC, approverEmails: [], approverRoles: ['gre-desk'] }))
    await assertFails(getDoc(doc(as(DESK), 'approvals/a1')))
    await assertFails(getDoc(doc(as(DESK), 'hr_requests/qr')))
  })
})

describe('staff access is unchanged', () => {
  it('admin, manager and the owner read every lead, visit, check-in and partner', async () => {
    for (const who of [ADMIN, MGR, OWNER])
      for (const path of ['crm_leads/l1', 'crm_visits/v1', 'gre_checkins/c1', 'gre_checkins/cdesk', 'crm_channel_partners/p1', 'shared_documents/access', 'crm_units/u1', 'lead_activities/a1', 'hr_employees/e1'])
        await assertSucceeds(getDoc(doc(as(who), path)))
  })
  it('an executive reads only own leads and check-ins, but every shared doc, unit and activity as before', async () => {
    await assertSucceeds(getDoc(doc(as(EXEC), 'crm_leads/l1')))
    await assertFails(getDoc(doc(as(EXEC2), 'crm_leads/l1')))
    await assertSucceeds(getDoc(doc(as(EXEC), 'gre_checkins/c1')))
    await assertFails(getDoc(doc(as(EXEC), 'gre_checkins/cdesk')))
    await assertSucceeds(getDocs(query(collection(as(EXEC), 'gre_checkins'), where('execEmail', '==', EXEC))))
    await assertFails(getDocs(collection(as(EXEC), 'gre_checkins')))
    for (const path of ['shared_documents/access', 'crm_units/u1', 'lead_activities/a1', 'hr_employees/e1', 'crm_channel_partners/p1'])
      await assertSucceeds(getDoc(doc(as(EXEC2), path)))
    await assertSucceeds(addDoc(collection(as(EXEC), 'lead_activities'), { leadId: 'l1', author_email: EXEC }))
  })
  it('accounts reads check-ins (default read roles); HR does not', async () => {
    await assertSucceeds(getDoc(doc(as(ACC), 'gre_checkins/c1')))
    await assertFails(getDoc(doc(as(HR), 'gre_checkins/c1')))
    await assertFails(getDoc(doc(as(HR), 'crm_channel_partners/p1')))
  })
  it('the admin read-role setting still widens or narrows staff', async () => {
    await settings({ crmReadRoles: ['admin', 'manager'], ownOnlyRoles: ['executive'] })
    await assertFails(getDoc(doc(as(EXEC), 'gre_checkins/c1')))
    await assertFails(getDoc(doc(as(EXEC), 'crm_channel_partners/p1')))
    await settings({ crmReadRoles: ['admin', 'manager', 'executive', 'accounts'], ownOnlyRoles: [] })
    await assertSucceeds(getDoc(doc(as(EXEC2), 'gre_checkins/c1')))
  })
  it('no staff role writes gre_* or partners, including the owner', async () => {
    for (const who of [OWNER, ADMIN, MGR, EXEC]) {
      await assertFails(setDoc(doc(as(who), 'gre_checkins/x'), { execEmail: who }))
      await assertFails(deleteDoc(doc(as(who), 'gre_checkins/c1')))
      await assertFails(updateDoc(doc(as(who), 'crm_channel_partners/p1'), { name: 'y' }))
      await assertFails(deleteDoc(doc(as(who), 'crm_channel_partners/p1')))
      await assertFails(getDoc(doc(as(who), 'gre_requests/r1')))
      await assertFails(setDoc(doc(as(who), 'gre_counters/direct'), { next: 2 }))
    }
  })
})
