// What reaches a restricted legal record: any of the person's numbers, emails or full names, and only theirs; requests saved
// before those were kept; and nothing of them left in a settled request.
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from '../phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('../phase4/testKit').createFake> }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async original => ({ ...(await original<object>()), getFirestore: () => fake.current!.db }))
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string, public details?: unknown) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
const erase = await import('./erase')
const { mentions } = await import('./kept')
const { crmApprovalDecide } = await import('../crmApprovals')

const PHONE = '9876543210'
const OTHER_PHONE = '9123456780'
const ADMIN = 'adm@x.com'
const ASKER = 'mgr@x.com'
const NEUTRAL = 'Cannot erase yet. An admin needs to check this request first.'
const REFUSED = 'Cannot erase: an admin needs to check this request first'
const call = (fn: unknown, email: string, data: unknown = {}) => (fn as (request: unknown) => Promise<any>)({ auth: authed(email, {} as never), data })
const doc = (path: string) => fake.current!.docs.get(path) as any
const put = (path: string, data: object) => void fake.current!.docs.set(path, structuredClone(data) as never)
const change = (path: string, over: object) => put(path, { ...doc(path), ...over })
const ask = (extra: object = {}) => call(erase.privacyEraseRequest, ASKER, { phone: PHONE, reason: 'asked by the person', ...extra })
const get = (id: string, email = ASKER) => call(erase.privacyRequestGet, email, { id })
const goOn = (id: string) => call(erase.privacyLegalCheck, ADMIN, { id })
const run = (id: string) => call(erase.privacyEraseRun, ASKER, { id })
const close = (id: string) => call(erase.privacyEraseClose, ADMIN, { id })
const decide = (approvalId: string, decision = 'approve') => call(crmApprovalDecide, 'two@x.com', { id: approvalId, decision, note: 'ok', listSeen: doc(`privacy_requests/${doc(`approvals/${approvalId}`).subjectId}`).digest })
const under = (name: string) => [...fake.current!.docs].filter(([path]) => path.startsWith(`${name}/`)).map(([path, row]) => ({ id: path.split('/')[1], ...row as any }))
const message = (work: Promise<unknown>) => work.then(() => 'went through', error => error.message as string)
const paper = (extra: object = {}) => ({ title: 'Land deed', links: [], restricted: true, allowed: [], ...extra })
const held = async () => { expect(await message(ask())).toBe(NEUTRAL); return under('privacy_requests')[0].id as string }
const approved = async () => { const { id, approvalId } = await ask(); await decide(approvalId); return id as string }
// As a request looked before names and contacts were kept.
const asOld = (id: string, over: object = {}) => {
  const { names: _names, contacts: _contacts, ...plan } = doc(`privacy_requests/${id}`).plan
  change(`privacy_requests/${id}`, { plan, ...over })
}

beforeEach(() => {
  fake.current = createFake()
  const users = [['adm', 'admin'], ['two', 'admin'], ['mgr', 'manager']]
  for (const [name, role] of users) put(`allowlist/${name}@x.com`, { role })
  put('shared_documents/access', { doc: { users: users.map(([name, roleId]) => ({ email: `${name}@x.com`, name, roleId, status: 'Active' })) } })
  put('privacy_settings/main', { roles: ['manager'] })
  put('crm_leads/l1', { name: 'Asha Rao', phone: `+91 ${PHONE}`, phoneKey: PHONE, altPhone: '+91 91234-56780', email: 'a@y.com', status: 'new', created: '2020-01-01T00:00:00.000Z' })
  put('crm_deals/d1', { leadId: 'l1', customer: 'Asha Rao', phone: PHONE })
  put('crm_customers/c1', { applicants: [{ name: 'Asha Rao', phone: PHONE }], phones: [PHONE] })
})
afterEach(() => { vi.restoreAllMocks() })

describe('how the name is written in a restricted record', () => {
  it.each([
    ['another case', 'Asha Rao', 'NOTICE TO ASHA RAO'], ['a no-break space', 'Asha Rao', 'to Asha\u00a0Rao.'], ['a new line', 'Asha Rao', 'to Asha\n  Rao'], ['quotes', 'Asha Rao', '("Asha Rao")'],
    ['spaces in the lead', '  Asha   Rao ', 'Asha Rao'], ['signs a pattern would read', 'Asha (Mrs.) Rao+', 'of Asha (Mrs.) Rao+'], ['non-Latin letters', 'आशा राव', 'नोटिस आशा राव को'],
    ['the accent as a separate mark', 'Ren\u00e9e Dubois', 'Rene\u0301e Dubois'], ['the accent left out', 'Ren\u00e9e Dubois', 'Renee Dubois'],
  ])('%s holds it', async (_, name, title) => {
    change('crm_leads/l1', { name })
    change('crm_customers/c1', { applicants: [{ name, phone: PHONE }] })
    put('legal_docs/zz9', paper({ title }))
    expect(await message(ask())).toBe(NEUTRAL)
  })
  // kept.ts: one word alone is too common to go by.
  it.each([['one word', 'Asha'], ['empty', ''], ['only spaces', '  '], ['null', null], ['a number', 5], ['an object', {}]])('a lead name that is %s holds nothing by name', async (_, name) => {
    put('crm_leads/l1', { ...doc('crm_leads/l1'), name })
    put('crm_customers/c1', { applicants: [{ name, phone: PHONE }], phones: [PHONE] })
    put('crm_deals/d1', { leadId: 'l1' })
    put('legal_docs/zz9', paper({ title: 'Asha Nair, 5' }))
    expect(await ask()).toMatchObject({ approvalId: expect.any(String) })
  })
  it('a name kept only on their deal holds it too', async () => {
    fake.current!.docs.delete('crm_leads/l1')
    fake.current!.docs.delete('crm_customers/c1')
    put('crm_deals/d1', { customer: 'Asha Rao', phone: PHONE })
    put('legal_docs/zz9', paper({ title: 'Notice to Asha Rao' }))
    expect(await message(ask())).toBe(NEUTRAL)
  })
})

describe('how a number or email is written in a restricted record', () => {
  it.each([
    ['the other number with +91 and dashes', '+91-91234-56780'], ['the other number with a zero in front', '091234 56780'], ['the number over two lines', '98765\n43210'], ['the number with a long dash', '98765\u201343210'],
    ['the email of the lead, asked for by number', 'Mail A@Y.COM'],
  ])('%s holds it', async (_, title) => {
    put('legal_docs/zz9', paper({ title }))
    expect(await message(ask())).toBe(NEUTRAL)
  })
  // An open case held by a number or email cannot be passed, so a stray match locks this person's erase to a stranger's case.
  it.each([['a one-digit other number', { altPhone: '0' }], ['a short other number', { altPhone: '12345' }], ['"na" for an email', { email: 'na' }], ['"-" for an email', { email: '-' }], ['an object for a number', { altPhone: {}, email: 7 }]])('%s does not tie them to a stranger\'s open case', async (_, over) => {
    change('crm_leads/l1', over)
    put('legal_cases/zz9', paper({ title: 'Banana farm - plot 12345', status: 'open', filedOn: '2020-10-10' }))
    expect(await message(ask())).toBe('went through')
  })
  it('brackets and dots may stand between the digits, but two fields never join into one number', async () => {
    put('legal_cases/zz9', paper({ title: 'Plot 98765', note: '43210', status: 'open' }))
    expect(await message(ask())).toBe('went through')
    put('legal_docs/zz9', paper({ title: '[98765].43210' }))
    expect(await message(ask())).toBe(NEUTRAL)
  })
  it('an email that ends in theirs is somebody else\'s', async () => {
    put('legal_cases/zz9', paper({ title: 'maya@y.com', status: 'open' }))
    expect(await message(ask())).toBe('went through')
  })
})

describe('records outside the legal registers, found by text', () => {
  const kept = async () => doc(`privacy_requests/${(await ask()).id}`).plan.kept as string[]
  it('a junk other number or email lists nobody else\'s record', async () => {
    change('crm_leads/l1', { altPhone: '0', email: 'na' })
    put('crm_units/x', { restriction: { reason: 'plot 10, name pending' } })
    expect(await kept()).not.toContain('crm_units/x')
  })
  it('an email that ends in theirs is somebody else\'s', async () => {
    put('crm_units/x', { restriction: { reason: 'maya@y.com' } })
    put('crm_units/mine', { restriction: { reason: 'for a@y.com.' } })
    const found = await kept()
    expect(found).toContain('crm_units/mine')
    expect(found).not.toContain('crm_units/x')
  })
  it('a name kept only on their deal is found', async () => {
    fake.current!.docs.delete('crm_leads/l1')
    fake.current!.docs.delete('crm_customers/c1')
    put('crm_deals/d1', { customer: 'Asha Rao', phone: PHONE })
    put('crm_units/x', { restriction: { reason: 'held for Asha Rao' } })
    expect(await kept()).toContain('crm_units/x')
  })
  it('their other number is found in an unrestricted legal record, and in a sending count with a foreign code', async () => {
    put('legal_docs/k', paper({ title: OTHER_PHONE, restricted: false }))
    put('wa_stats/2026-01-05', { recipients: { [`1${PHONE}`]: true } })
    expect(await kept()).toEqual(expect.arrayContaining(['legal_docs/k', 'wa_stats/2026-01-05']))
  })
})

describe('a number with a country or trunk code', () => {
  it.each<[string, string, boolean]>([
    ['+971 50 123 4567', '1501234567', true], ['00971 50 123 4567', '1501234567', true], ['0091 98765 43210', PHONE, true],
    ['14155550123', '4155550123', true], ['+1 (415) 555-0123', '4155550123', true], [`560001 ${PHONE}`, PHONE, true],
    [`123456${PHONE}`, PHONE, false], [`${PHONE}1`, PHONE, false],
  ])('%s against %s: %s', (text, phone, found) => {
    expect(mentions([{ phone, email: '' }])({ text })).toBe(found)
  })
  it('stays quick on a long run of digits or spaces', () => {
    const named = mentions([{ phone: PHONE, email: 'a@y.com' }])
    const from = Date.now()
    for (const text of ['9'.repeat(10_000), `9${' '.repeat(10_000)}8`, '9 '.repeat(5_000), '98765 '.repeat(1_700)]) expect(named({ text })).toBe(false)
    expect(Date.now() - from).toBeLessThan(1000)
  })
})

describe('two people on one number', () => {
  beforeEach(() => {
    put('crm_leads/l2', { name: 'Ravi Kumar', phone: PHONE, phoneKey: PHONE, altPhone: '9000000002', email: 'ravi@y.com', status: 'new', created: '2020-01-01T00:00:00.000Z' })
    put('crm_customers/c1', { applicants: [{ name: 'Asha Rao', phone: PHONE }, { name: 'Ravi Kumar', phone: PHONE, email: 'ravi@y.com' }], phones: [PHONE] })
  })
  it.each(['Ravi Kumar', 'ravi@y.com', '90000 00002'])('a record with only "%s" holds his erase, not hers', async title => {
    put('legal_cases/zz9', paper({ title, status: 'open' }))
    expect(await ask({ people: ['Asha Rao'] })).toMatchObject({ approvalId: expect.any(String) })
    expect(await message(ask({ people: ['Ravi Kumar'] }))).toBe(NEUTRAL)
  })
  it('the shared number holds both', async () => {
    put('legal_docs/zz9', paper({ title: PHONE }))
    for (const name of ['Asha Rao', 'Ravi Kumar']) expect(await message(ask({ people: [name] }))).toBe(NEUTRAL)
  })
})

describe('an open restricted case', () => {
  it('with only the name is passed by an admin, and holds again once it has a number', async () => {
    put('legal_cases/zz9', paper({ title: 'Asha Rao', status: 'open' }))
    const id = await held()
    expect(await get(id, ADMIN)).toMatchObject({ mayGoOn: true, legal: [{ path: 'legal_cases/zz9' }] })
    await decide((await goOn(id)).approvalId)
    change('legal_cases/zz9', { title: `Asha Rao ${OTHER_PHONE}` })
    expect(await message(run(id))).toBe(REFUSED)
    expect(await message(goOn(id))).toBe('A case is still open. Close it first.')
    change('legal_cases/zz9', { status: 'closed' })
    await goOn(id)
    expect((await run(id)).status).toBe('done')
  })
  it('that is not restricted does not hold by name or number alone', async () => {
    put('legal_cases/k', paper({ title: `Asha Rao ${OTHER_PHONE}`, status: 'open', restricted: false }))
    expect((await run(await approved())).status).toBe('done')
  })
  it('found by name alone is never given away, in an answer, the bell or the logs', async () => {
    const logs = (['log', 'info', 'warn', 'error'] as const).map(kind => vi.spyOn(console, kind).mockImplementation(() => {}))
    put('legal_cases/zz9', paper({ title: 'Asha Rao', status: 'open' }))
    const id = await held()
    const seen = JSON.stringify([{ ...await get(id), legal: null }, await call(erase.privacyRequestList, ASKER), under('notifications').map(({ requestId, title }) => [requestId, title]), await message(goOn(id).then(() => call(erase.privacyLegalCheck, ASKER, { id })))])
    expect(seen).not.toMatch(/legal_|zz9|restrict|court|case/i)
    expect(seen).not.toMatch(new RegExp(`${OTHER_PHONE}|a@y`))
    expect(JSON.stringify(logs.flatMap(log => log.mock.calls))).not.toMatch(/zz9|Asha|legal_/)
  })
})

describe('a request saved before names and contacts were kept', () => {
  it('has the same fingerprint, is approved and runs to the end', async () => {
    const { id, approvalId } = await ask()
    const { digest, plan } = doc(`privacy_requests/${id}`)
    expect(plan).toMatchObject({ names: ['Asha Rao'], contacts: expect.arrayContaining([{ email: '', phone: OTHER_PHONE }]) })
    expect(digest).toBe(createHash('sha1').update(JSON.stringify([plan.entries.filter((entry: { c: string }) => !/^(notifications|mail_outbox|wa_outbox|wa_stats)$/.test(entry.c)), plan.mergedBefore])).digest('hex'))
    asOld(id)
    await decide(approvalId)
    expect((await run(id)).status).toBe('done')
  })
  it('waiting for a check, it goes on and gains them', async () => {
    put('legal_docs/zz9', paper({ title: PHONE }))
    const id = await held()
    asOld(id)
    await decide((await goOn(id)).approvalId)
    expect((await run(id)).status).toBe('done')
  })
})

it('a number changed on the lead while the approval waits: the admin is offered the check the approver is told to get', async () => {
  const { id, approvalId } = await ask()
  change('crm_leads/l1', { altPhone: '9000000009' })
  put('legal_docs/zz9', paper({ title: '9000000009' }))
  expect(await message(decide(approvalId))).toContain('an admin needs to check this request first')
  expect(await get(id, ADMIN)).toMatchObject({ needsAdmin: true, mayGoOn: true })
})

describe('a run that crashed after erasing', () => {
  it.each([['the name', 'Asha Rao'], ['another number', OTHER_PHONE], ['another email', 'a@y.com']])('still knows %s: the next run stops, and is finished after the check', async (_, title) => {
    const id = await approved()
    const db = fake.current!.db as any
    const real = db.runTransaction
    let calls = 0
    db.runTransaction = (work: never) => (++calls > 1 ? Promise.reject(new Error('crashed')) : real(work))
    expect(await message(run(id))).toBe('crashed')
    db.runTransaction = real
    expect(doc('crm_leads/l1').name).toBe('Erased')
    put('legal_docs/zz9', paper({ title }))
    expect(await run(id)).toEqual({ id, status: 'stopped', reason: REFUSED })
    expect(await message(run(id))).toBe(REFUSED)
    await goOn(id)
    const next = await run(id)
    if (next.approvalId) { await decide(next.approvalId); await run(id) }
    expect(doc(`privacy_requests/${id}`).status).toBe('done')
    expect(JSON.stringify(doc(`privacy_requests/${id}`))).not.toMatch(/Asha|9123456780|9876543210|@y\.com/)
  })
})

describe('a settled request', () => {
  const GONE = /Asha|9123456780|9876543210|@y\.com/
  const saved = (id: string) => JSON.stringify(doc(`privacy_requests/${id}`))
  it('done, rejected, stale or closed after a stop: keeps no name, number or email', async () => {
    const rejected = await ask()
    await decide(rejected.approvalId, 'reject')
    const stale = await approved()
    change('crm_leads/l1', { city: 'Pune' })
    expect(await message(run(stale))).toMatch(/have changed since the approval/)
    const stopped = await approved()
    change(`privacy_requests/${stopped}`, { status: 'running' })
    put('legal_docs/zz9', paper({ title: 'Asha Rao' }))
    expect((await run(stopped)).status).toBe('stopped')
    await close(stopped)
    fake.current!.docs.delete('legal_docs/zz9')
    const done = await approved()
    expect((await run(done)).status).toBe('done')
    expect([rejected.id, stale, stopped, done].map(id => [doc(`privacy_requests/${id}`).status, GONE.test(saved(id))])).toEqual([['rejected', false], ['stale', false], ['closed', false], ['done', false]])
  })
  it('keeps no other number in the paths of what was kept', async () => {
    put(`wa_optouts/${OTHER_PHONE}`, { phoneKey: OTHER_PHONE, leadId: 'l1' })
    const id = await approved()
    expect((await run(id)).status).toBe('done')
    expect(saved(id)).toContain('wa_optouts/')
    expect(saved(id)).not.toContain(OTHER_PHONE)
  })
})

describe('a damaged legal record of someone else', () => {
  it.each([['no links', { links: undefined }], ['links null', { links: null }], ['a null link', { links: [null] }], ['links text', { links: 'c1' }], ['a link without an id', { links: [{ kind: 'customer' }] }], ['title a number', { title: 5, status: {} }]])('%s: does not stop this erase', async (_, over) => {
    for (const name of ['legal_docs', 'legal_cases']) put(`${name}/k`, paper({ status: 'open', ...over }))
    expect(await message(ask())).toBe('went through')
  })
})
