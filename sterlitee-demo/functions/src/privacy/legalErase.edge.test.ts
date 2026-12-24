// R8: erasing a person who appears in legal records. A restricted record is never given away, only an admin lets the erase go
// on, an open case always holds, and no legal record is ever changed.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string, public details?: unknown) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})

const erase = await import('./erase')
const { crmApprovalDecide } = await import('../crmApprovals')

const PHONE = '9876543210'
const ADMIN = 'adm@x.com'
const OTHER = 'two@x.com'
const ASKER = 'mgr@x.com'
const call = (fn: unknown, email: string, data: unknown = {}) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email, {} as never), data })
const doc = (path: string) => fake.current!.docs.get(path) as any
const put = (path: string, data: object) => void fake.current!.docs.set(path, structuredClone(data) as never)
const ask = (email = ASKER, extra: object = {}) => call(erase.privacyEraseRequest, email, { phone: PHONE, reason: 'asked by the person', ...extra })
const get = (id: string, email = ASKER) => call(erase.privacyRequestGet, email, { id })
const goOn = (id: string, email = ADMIN) => call(erase.privacyLegalCheck, email, { id })
const run = (id: string, email = ADMIN) => call(erase.privacyEraseRun, email, { id })
const decide = (approvalId: string, email = OTHER) => call(crmApprovalDecide, email, { id: approvalId, decision: 'approve', note: 'ok', listSeen: doc(`privacy_requests/${doc(`approvals/${approvalId}`).subjectId}`).digest })
const under = (name: string) => [...fake.current!.docs].filter(([path]) => path.startsWith(`${name}/`)).map(([path, row]) => ({ id: path.split('/')[1], ...row as any }))
const requests = () => under('privacy_requests')
const failure = async (work: Promise<unknown>) => { const error = await work.then(() => { throw new Error('was not refused') }, found => found); return { code: error.code, message: error.message, details: error.details } }
const NEUTRAL = 'Cannot erase yet. An admin needs to check this request first.'
const GIVEAWAY = /legal|restrict|case|court|deed|Land|zz9/i
const record = (extra: object = {}) => ({ title: 'Land deed', links: [{ kind: 'customer', id: 'c1' }], restricted: true, allowed: [], ...extra })
const HOLDS: [string, string, object][] = [
  ['a restricted document', 'legal_docs/zz9', {}],
  ['a restricted document linked by a deal', 'legal_docs/zz9', { links: [{ kind: 'unit', id: 'u' }, { kind: 'deal', id: 'd1' }] }],
  ['a restricted archived document', 'legal_docs/zz9', { archived: true }],
  ['a restricted closed case', 'legal_cases/zz9', { status: 'closed' }],
  ['a restricted open case', 'legal_cases/zz9', { status: 'open' }],
  ['a restricted stayed case', 'legal_cases/zz9', { status: 'stayed' }],
  ['a restricted open obligation', 'legal_obligations/zz9', { status: 'open' }],
  ['a restricted done obligation', 'legal_obligations/zz9', { status: 'done' }],
]

beforeEach(() => {
  fake.current = createFake()
  // The shared fake has no batch yet.
  const db = fake.current.db as any
  db.batch ??= () => {
    const writes: (() => Promise<unknown>)[] = []
    const add = (kind: string) => (ref: any, ...rest: unknown[]) => void writes.push(() => ref[kind](...rest))
    return { set: add('set'), update: add('update'), delete: add('delete'), commit: async () => { for (const write of writes) await write() } }
  }
  const users = [['adm', 'admin'], ['two', 'admin'], ['mgr', 'manager'], ['exe', 'executive']]
  for (const [name, role] of users) put(`allowlist/${name}@x.com`, { role })
  put('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  // The person asking may use Privacy but has nothing to do with Legal.
  put('privacy_settings/main', { roles: ['manager'] })
  put('crm_leads/l1', { name: 'Asha Rao', phone: `+91 ${PHONE}`, phoneKey: PHONE, email: 'a@y.com', status: 'new', created: '2020-01-01T00:00:00.000Z' })
  put('crm_deals/d1', { leadId: 'l1', customer: 'Asha Rao', phone: PHONE })
  put('crm_customers/c1', { applicants: [{ name: 'Asha Rao', phone: PHONE }], phones: [PHONE] })
})

describe('what someone without access is told', () => {
  it.each(HOLDS)('%s: one neutral sentence, and nothing in the request, the list or the bell', async (_, path, extra) => {
    put(path, record(extra))
    const { details, ...refusal } = await failure(ask())
    expect(refusal).toEqual({ code: 'failed-precondition', message: NEUTRAL })
    const [{ id }] = requests()
    // At most the id of their own request comes with it.
    expect(details ?? { check: id }).toEqual({ check: id })
    const { legal, ...rest } = await get(id)
    expect(rest).toMatchObject({ status: 'check', needsAdmin: true, mayGoOn: false })
    expect(legal).toEqual([])
    expect(JSON.stringify(rest)).not.toMatch(GIVEAWAY)
    expect(JSON.stringify(await call(erase.privacyRequestList, ASKER))).not.toMatch(GIVEAWAY)
    expect(JSON.stringify([under('approvals'), under('crm_tasks'), under('mail_outbox')])).toBe('[[],[],[]]')
    expect(JSON.stringify(under('notifications').map(({ title, body, leadId, id: key }) => [title, body, leadId, key]))).not.toMatch(GIVEAWAY)
  })

  it('a restricted record and an open case that is not restricted look the same', async () => {
    const seen = []
    for (const row of [record({ status: 'open', restricted: false }), record({ status: 'open' })]) {
      put('legal_cases/zz9', row)
      await failure(ask())
      // The version is a code of the whole list; it says nothing by itself.
      const { version: _version, ...rest } = await get(requests()[0].id)
      seen.push(rest)
    }
    expect(seen[0]).toEqual(seen[1])
  })

  it('a record restricted after the request was made is no longer named', async () => {
    put('legal_docs/zz9', record({ restricted: false }))
    const { id } = await ask()
    put('legal_docs/zz9', record())
    const seen = await get(id)
    expect(seen.needsAdmin).toBe(true)
    expect(JSON.stringify([seen.kept, seen.keptReasons])).not.toMatch(/zz9|legal/)
  })

  it('beside another reason, the same neutral words', async () => {
    put('legal_docs/zz9', record())
    put('crm_bookings/b1', { dealId: 'd1', customerId: 'c1', status: 'confirmed' })
    expect((await failure(ask())).message).toBe('Cannot erase: there is an open booking; an admin needs to check this request first')
    expect(requests()).toEqual([])
  })

  it('nothing about a restricted record that concerns someone else', async () => {
    put('legal_docs/zz9', record({ links: [{ kind: 'customer', id: 'c2' }, { kind: 'unit', id: 'c1' }, { kind: 'partner', id: 'd1' }] }))
    const { id } = await ask()
    const seen = await get(id)
    expect(seen).toMatchObject({ status: 'pending', needsAdmin: false, legal: [] })
    expect(JSON.stringify(seen.kept)).not.toMatch(GIVEAWAY)
  })

  it('nor at any later step: running it, a stop halfway, the approval and the finished request', async () => {
    const neutral = 'Cannot erase: an admin needs to check this request first'
    const { id, approvalId } = await ask()
    await decide(approvalId)
    put('legal_docs/zz9', record())
    expect((await failure(run(id, ASKER))).message).toBe(neutral)
    put(`privacy_requests/${id}`, { ...doc(`privacy_requests/${id}`), status: 'running' })
    expect(await run(id, ASKER)).toEqual({ id, status: 'stopped', reason: neutral })
    expect((await failure(run(id, ASKER))).message).toBe(neutral)
    const { legal, ...stopped } = await get(id)
    expect(legal).toEqual([])
    expect(JSON.stringify(stopped)).not.toMatch(GIVEAWAY)
    await goOn(id)
    const next = await run(id, ASKER)
    if (next.approvalId) { await decide(next.approvalId); await run(id, ASKER) }
    const { legal: after, ...done } = await get(id)
    expect(done.status).toBe('done')
    expect(after).toEqual([])
    expect(JSON.stringify(done)).not.toMatch(GIVEAWAY)
    expect(JSON.stringify([under('approvals'), under('notifications')])).not.toMatch(/zz9|Land|restrict/)
  })

  it('someone named on the record sees its title, but cannot go on', async () => {
    put('legal_settings/main', { viewRoles: ['manager'] })
    put('legal_docs/zz9', record({ allowed: [ASKER] }))
    await failure(ask())
    const [{ id }] = requests()
    expect(await get(id)).toMatchObject({ mayGoOn: false, legal: [{ path: 'legal_docs/zz9', title: 'Land deed', open: false }] })
    // Their role loses the page: named or not, it is hidden again.
    put('legal_settings/main', { viewRoles: [] })
    const { legal, ...rest } = await get(id)
    expect(legal).toEqual([])
    expect(JSON.stringify(rest)).not.toMatch(GIVEAWAY)
  })
})

describe('a restricted record with no link, that only names the person', () => {
  const REACHED: [string, string, object][] = [
    ['the number', 'legal_docs/zz9', { title: `Notice to ${PHONE}` }],
    ['the number with +91 and spaces', 'legal_docs/zz9', { title: 'Notice to +91 98765 43210' }],
    ['the number with dashes, in a version note', 'legal_docs/zz9', { versions: [{ n: 1, note: '98765-43210' }] }],
    ['the number in a hearing of a closed case', 'legal_cases/zz9', { status: 'closed', hearings: [{ id: 'h1', purpose: `(98765) 43210 to attend` }] }],
    ['the number stored as a number', 'legal_docs/zz9', { custom: { contact: 9876543210 } }],
    ['the number in an obligation outcome', 'legal_obligations/zz9', { status: 'done', outcome: `call ${PHONE}` }],
  ]
  const bare = (extra: object) => record({ title: 'Land', links: [], ...extra })
  it.each(REACHED)('%s holds it in the same words, an admin goes on, and it stays as it was', async (_, path, extra) => {
    put(path, bare(extra))
    expect((await failure(ask())).message).toBe(NEUTRAL)
    const [{ id }] = requests()
    const { legal, ...rest } = await get(id)
    expect(legal).toEqual([])
    expect(JSON.stringify(rest)).not.toMatch(GIVEAWAY)
    expect((await get(id, ADMIN)).legal).toMatchObject([{ path }])
    await decide((await goOn(id)).approvalId)
    expect(await run(id)).toMatchObject({ status: 'done' })
    expect(doc(path)).toEqual(bare(extra))
    expect(JSON.stringify([under('approvals'), under('notifications')])).not.toMatch(/zz9|Land|restrict/)
  })
  it('the email, however it is written', async () => {
    put('legal_docs/zz9', bare({ title: 'Mail to A@Y.com' }))
    expect((await failure(call(erase.privacyEraseRequest, ASKER, { email: 'a@y.com', reason: 'asked' }))).message).toBe(NEUTRAL)
  })
  it('added after the approval stops the run', async () => {
    const { id, approvalId } = await ask()
    await decide(approvalId)
    put('legal_docs/zz9', bare({ title: PHONE }))
    expect((await failure(run(id, ASKER))).message).toBe('Cannot erase: an admin needs to check this request first')
    expect(doc('crm_leads/l1').name).toBe('Asha Rao')
    await goOn(id)
    expect(await run(id)).toMatchObject({ status: 'done' })
  })
  it('another number, email or name does not hold it', async () => {
    put('legal_docs/a', bare({ title: 'Asha Raoji 9876543211, b@y.com' }))
    put('legal_docs/b', bare({ title: '98765 4321' }))
    expect(await ask()).toMatchObject({ approvalId: expect.any(String) })
  })
  it('an open restricted case that only names them lets an admin go on only when closed', async () => {
    put('legal_cases/zz9', bare({ status: 'open', caseNumber: PHONE }))
    await failure(ask())
    const [{ id }] = requests()
    await expect(goOn(id)).rejects.toThrow('A case is still open')
    put('legal_cases/zz9', bare({ status: 'closed', caseNumber: PHONE }))
    expect(await goOn(id)).toMatchObject({ status: 'pending' })
  })
})

describe('the notice to admins', () => {
  it('goes to each admin once, in neutral words, however often it is asked', async () => {
    put('legal_docs/zz9', record())
    await failure(ask())
    for (const { id } of under('notifications')) put(`notifications/${id}`, { ...doc(`notifications/${id}`), read: true })
    for (let time = 0; time < 2; time += 1) await failure(ask())
    const notices = under('notifications')
    expect(notices.every(row => row.read === true)).toBe(true)
    expect(notices.map(row => row.toEmail).sort()).toEqual([ADMIN, OTHER])
    expect(JSON.stringify(notices.map(({ title, body, leadId }) => [title, body, leadId]))).not.toMatch(/legal|restrict|deed|case|zz9|Asha|9876543210/i)
  })
  it('skips an admin who left', async () => {
    put('hr_employees/e1', { email: 'Two@x.com', status: 'exited' })
    put('legal_docs/zz9', record())
    await failure(ask())
    expect(under('notifications').map(row => row.toEmail)).toEqual([ADMIN])
  })
  it('is not sent when nothing holds the request', async () => {
    await ask()
    expect(under('notifications').filter(row => /check/i.test(`${row.kind} ${row.title}`))).toEqual([])
  })
})

describe('going on past the check', () => {
  it('is for admins alone: every other caller is refused in every state and nothing moves', async () => {
    put('legal_docs/a', record({ allowed: [ASKER, 'exe@x.com'] }))
    put('legal_settings/main', { viewRoles: ['manager', 'executive'], manageRoles: ['manager'] })
    await failure(ask())
    const [{ id }] = requests()
    for (const status of ['check', 'pending', 'approved', 'stopped', 'done']) {
      put(`privacy_requests/${id}`, { ...doc(`privacy_requests/${id}`), status })
      const before = structuredClone(doc(`privacy_requests/${id}`))
      for (const email of [ASKER, 'exe@x.com', 'stranger@x.com']) expect((await failure(goOn(id, email))).code).toBe('permission-denied')
      await expect((erase.privacyLegalCheck as any)({ data: { id } })).rejects.toBeTruthy()
      expect(doc(`privacy_requests/${id}`)).toEqual(before)
    }
  })
  it('cannot be done from the request itself, or by running it', async () => {
    put('legal_docs/a', record())
    await failure(ask(ASKER, { checked: ['legal_docs/a'], status: 'pending' }))
    const [request] = requests()
    expect([request.status, request.checked]).toEqual(['check', undefined])
    expect((await failure(run(request.id, ASKER))).code).toBe('failed-precondition')
    expect(requests()).toEqual([request])
  })

  it('erases the person after a normal approval and leaves every record as it was', async () => {
    const rows = { 'legal_docs/a': record(), 'legal_cases/b': record({ status: 'closed' }), 'legal_obligations/c': record({ status: 'open' }), 'legal_docs/d': record({ restricted: false }) }
    for (const [path, row] of Object.entries(rows)) put(path, row)
    await failure(ask())
    const [{ id }] = requests()
    const { approvalId } = await goOn(id)
    expect(doc('crm_leads/l1').name).toBe('Asha Rao')
    await expect(run(id)).rejects.toMatchObject({ code: 'failed-precondition' })
    await decide(approvalId)
    expect(await run(id)).toMatchObject({ status: 'done' })
    expect(doc('crm_leads/l1').name).toBe('Erased')
    for (const [path, row] of Object.entries(rows)) expect(doc(path)).toEqual(row)
    expect(under('privacy_log').find(row => row.action === 'legal-check')).toMatchObject({ by: ADMIN, requestId: id, records: ['legal_cases/b', 'legal_docs/a', 'legal_obligations/c'] })
    expect((await get(id, ADMIN)).legal).toHaveLength(3)
  })

  it.each([['open', false], ['open', true], ['stayed', false], ['stayed', true]])('is refused for a case that is %s (restricted: %s), and nothing moves', async (status, restricted) => {
    put('legal_docs/a', record())
    put('legal_cases/k', record({ status, restricted }))
    await failure(ask())
    const before = structuredClone(requests())
    expect((await failure(goOn(before[0].id))).message).toBe('A case is still open. Close it first.')
    expect(requests()).toEqual(before)
    expect(under('approvals')).toEqual([])
  })

  it('does not cover a case reopened, or a restricted record added, later', async () => {
    put('legal_cases/k', record({ status: 'closed' }))
    await failure(ask())
    const [{ id }] = requests()
    await decide((await goOn(id)).approvalId)
    put('legal_cases/k', record({ status: 'open' }))
    await expect(run(id)).rejects.toThrow(/an admin needs to check/)
    await expect(goOn(id)).rejects.toThrow('A case is still open')
    put('legal_cases/k', record({ status: 'closed' }))
    put('legal_docs/new', record())
    await expect(run(id)).rejects.toThrow(/an admin needs to check/)
    await goOn(id)
    expect(await run(id)).toMatchObject({ status: 'done' })
  })

  it('a record restricted while the approval waits holds the approver until then', async () => {
    const { id, approvalId } = await ask()
    put('legal_docs/zz9', record())
    expect((await failure(decide(approvalId))).message).toMatch(/an admin needs to check this request first/)
    expect(doc(`privacy_requests/${id}`).status).toBe('pending')
    await goOn(id)
    await decide(approvalId)
    expect(doc(`privacy_requests/${id}`).status).toBe('approved')
  })

  it('is offered once the open case is closed', async () => {
    put('legal_cases/k', record({ status: 'open', restricted: false }))
    await failure(ask())
    const [{ id }] = requests()
    put('legal_cases/k', record({ status: 'closed', restricted: false }))
    // The screen shows its button by this answer alone; without it only Close is left.
    expect(await get(id, ADMIN)).toMatchObject({ status: 'check', mayGoOn: true })
  })

  it('works when a customer with a restricted record was added while the request waited', async () => {
    put('legal_docs/a', record())
    await failure(ask())
    const [{ id }] = requests()
    put('crm_customers/c9', { applicants: [{ name: 'Asha Rao', phone: PHONE }], phones: [PHONE] })
    put('legal_docs/b', record({ links: [{ kind: 'customer', id: 'c9' }] }))
    // Refused once to show the new record is fine; refused every time is not.
    const result = await goOn(id).catch(() => undefined) ?? await goOn(id)
    expect(result.status).toBe('pending')
  })

  it('pressed twice at once asks for one approval', async () => {
    put('legal_docs/a', record())
    await failure(ask())
    const [{ id }] = requests()
    await Promise.allSettled([goOn(id), goOn(id, OTHER)])
    expect(under('approvals').filter(row => row.status === 'pending')).toHaveLength(1)
  })

  it('is refused for requests that are closed or unknown, and closing drops the number', async () => {
    put('legal_docs/a', record())
    await failure(ask())
    const [{ id }] = requests()
    await call(erase.privacyEraseClose, ASKER, { id })
    expect(JSON.stringify(doc(`privacy_requests/${id}`))).not.toContain(PHONE)
    for (const which of [id, 'nope']) expect((await failure(goOn(which))).code).toBe('failed-precondition')
  })
})

describe('asking again while held', () => {
  it('keeps one request for the same person', async () => {
    put('legal_docs/a', record())
    for (const email of [ASKER, ASKER, ADMIN]) await failure(ask(email))
    expect(requests()).toHaveLength(1)
  })
  it('for another person on the same number does not replace the first', async () => {
    put('crm_leads/l2', { name: 'Ravi Kumar', phone: PHONE, phoneKey: PHONE, email: 'r@y.com', status: 'new', created: '2020-01-01T00:00:00.000Z' })
    put('crm_customers/c2', { applicants: [{ name: 'Ravi Kumar', phone: PHONE }], phones: [PHONE] })
    put('legal_docs/a', record())
    put('legal_docs/b', record({ links: [{ kind: 'customer', id: 'c2' }] }))
    for (const name of ['Asha Rao', 'Ravi Kumar']) expect((await failure(ask(ASKER, { people: [name] }))).message).toBe(NEUTRAL)
    expect(requests().map(row => row.include).sort()).toEqual([['Asha Rao'], ['Ravi Kumar']])
  })
})
