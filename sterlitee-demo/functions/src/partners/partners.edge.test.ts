import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as fake from './occFirestore.testutil'

vi.mock('firebase-admin/firestore', async () => (await import('./occFirestore.testutil')).firestoreMock)

const { partnerArchive, partnerFileAdd, partnerSave } = await import('./partners')
const { runPartnerExpiry } = await import('./partnerExpiry')
const { crmApprovalDecide } = await import('../crmApprovals')

type Row = Record<string, any>
const SETTINGS = 'shared_documents/crm_settings'
const PAN = 'ABCDE1234F'
const OTHER_PAN = 'PQRST9876K'
const call = (fn: unknown, email: string | null, data: unknown) => (fn as { run: (value: object) => Promise<any> }).run({ data, ...(email ? { auth: { uid: email, token: { email, email_verified: true } } } : {}) })
const save = (data: object, who: string | null = 'acc@x.com') => call(partnerSave, who, { kind: 'cp', name: 'Acme Realty', ...data })
const archive = (id: string, version: unknown, archived = true, who = 'acc@x.com') => call(partnerArchive, who, { id, version, archived })
const addFile = (id: string, data: object = {}, who = 'acc@x.com') => call(partnerFileAdd, who, { id, kind: 'kyc', docType: 'pan', name: 'PAN card', path: `partners/${id}/a.pdf`, ...data })
const partner = (id: string) => fake.docs.get(`crm_partners/${id}`)!
const partners = () => [...fake.docs.keys()].filter(path => path.startsWith('crm_partners/'))
const approvals = () => [...fake.docs].filter(([path]) => path.startsWith('approvals/'))
const decideLast = (decision: string, who = 'boss@x.com') => call(crmApprovalDecide, who, { id: approvals().at(-1)![0].split('/')[1], decision })
const doc = () => fake.docs.get(SETTINGS)!.doc as Row
const list = () => doc().lists.channelPartners as Row[]
const item = (id: string) => list().find(entry => entry.id === id)
const setDoc = (patch: Row) => fake.docs.set(SETTINGS, { doc: { ...doc(), ...patch }, updatedAt: 'old' })
const noApproval = () => setDoc({ partners: { approvalRequired: false } })
const outcomes = async (work: Promise<unknown>[]) => (await Promise.allSettled(work)).map(result => (result.status === 'fulfilled' ? 'ok' : String((result.reason as { code?: unknown }).code))).sort()

beforeEach(() => {
  fake.reset()
  fake.docs.set(SETTINGS, {
    updatedAt: 'old',
    doc: {
      lists: { channelPartners: [{ id: 'c-old111', label: 'Old Partner', active: true, color: 'blue' }, { id: 'c-hid222', label: 'Hidden One', active: false }], sources: [{ id: 'c-src1', label: 'Radio', active: true }] },
      commission: { rules: [{ id: 'r1', partnerId: 'c-old111' }] },
      notes: 'kept',
    },
  })
  for (const [email, role] of [['boss@x.com', 'admin'], ['boss2@x.com', 'admin'], ['acc@x.com', 'accounts'], ['exec@x.com', 'executive'], ['mgr@x.com', 'manager'], ['hr@x.com', 'hr']]) fake.docs.set(`allowlist/${email}`, { role })
})

describe('who may manage partners', () => {
  it.each(['exec@x.com', 'mgr@x.com', 'hr@x.com', 'stranger@x.com'])('%s is refused on save, archive and files', async who => {
    const saved = await save({})
    const before = structuredClone(partner(saved.id))
    for (const work of [save({ name: 'Other' }, who), archive(saved.id, 1, true, who), addFile(saved.id, {}, who)]) await expect(work).rejects.toMatchObject({ code: 'permission-denied' })
    expect(partner(saved.id)).toEqual(before)
    expect(partners()).toHaveLength(1)
  })
  it('refuses a signed-out caller, and allows an admin', async () => {
    await expect(save({}, null)).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(save({}, 'boss@x.com')).resolves.toMatchObject({ status: 'pending' })
  })
})

describe('approval before active', () => {
  it('an active newcomer never appears before the decision, whatever status is sent', async () => {
    const saved = await save({ status: 'active', archived: true, approvedBy: 'me', version: 99, listItemId: undefined })
    expect(partner(saved.id)).toMatchObject({ status: 'pending', archived: false, version: 1 })
    expect(partner(saved.id).approvedBy).toBeUndefined()
    expect(item(saved.id)!.active).toBe(false)
  })
  it('the accounts requester cannot approve it even when accounts is the approver', async () => {
    setDoc({ approvals: { chains: { partner: [{ upTo: null, steps: [{ kind: 'role', role: 'accounts' }] }] } } })
    const saved = await save({})
    await expect(decideLast('approve', 'acc@x.com')).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(partner(saved.id).status).toBe('pending')
  })
  it('an agency waits too, then becomes active without touching the list', async () => {
    const saved = await save({ kind: 'agency' })
    expect(saved.status).toBe('pending')
    const before = structuredClone(list())
    await decideLast('approve')
    expect(partner(saved.id).status).toBe('active')
    expect(list()).toEqual(before)
  })
  it('approving a partner that was edited meanwhile keeps the edit', async () => {
    const saved = await save({})
    await save({ id: saved.id, version: 1, name: 'Acme Renamed', state: 'Goa' })
    await decideLast('approve')
    expect(partner(saved.id)).toMatchObject({ name: 'Acme Renamed', state: 'Goa', status: 'active', version: 3 })
    expect(item(saved.id)).toMatchObject({ label: 'Acme Renamed', active: true })
  })
  it('two admins deciding at once settle it once', async () => {
    const saved = await save({})
    expect(await outcomes([decideLast('approve'), decideLast('reject', 'boss2@x.com')])).toEqual(['failed-precondition', 'ok'])
    expect(partner(saved.id).version).toBe(2)
  })
})

describe('names already on the list', () => {
  it.each(['Old Partner', '  OLD partner  '])('%j keeps the list id and is active with no approval', async name => {
    expect(await save({ name })).toEqual({ id: 'c-old111', status: 'active', version: 1 })
    expect(approvals()).toEqual([])
    expect(item('c-old111')).toMatchObject({ active: true, color: 'blue' })
    expect(doc().commission.rules[0].partnerId).toBe('c-old111')
  })
  it('renaming keeps the id', async () => {
    await save({ name: 'Old Partner' })
    await expect(save({ id: 'c-old111', version: 1, name: 'New Name' })).resolves.toEqual({ id: 'c-old111', status: 'active', version: 2 })
    expect(item('c-old111')!.label).toBe('New Name')
    expect(list()).toHaveLength(2)
  })
  it('an entry the admin hid is not switched back on without approval', async () => {
    const saved = await save({ name: 'Hidden One' })
    expect(saved).toMatchObject({ id: 'c-hid222', status: 'pending' })
    expect(item('c-hid222')!.active).toBe(false)
  })
  it('refuses a list id that does not exist', async () => {
    await expect(save({ listItemId: 'c-none99' })).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('duplicates', () => {
  it('lets only one of five parallel saves take a PAN', async () => {
    const result = await outcomes([1, 2, 3, 4, 5].map(n => save({ name: `P${n}`, pan: PAN })))
    expect(result.filter(code => code === 'ok')).toHaveLength(1)
    expect(partners()).toHaveLength(1)
    expect(fake.hooks.retries).toBeGreaterThan(0)
  })
  it('lets only one of two parallel agencies take a GSTIN', async () => {
    const gstin = `29${PAN}1Z5`
    expect(await outcomes([save({ kind: 'agency', name: 'A', gstin }), save({ kind: 'agency', name: 'B', gstin })])).toEqual(['already-exists', 'ok'])
  })
  it('lets only one of two parallel saves take a channel partner name', async () => {
    expect(await outcomes([save({}), save({ name: 'ACME REALTY' })])).toEqual(['already-exists', 'ok'])
    expect(list()).toHaveLength(3)
  })
  it('treats the PAN case-insensitively, across kinds, and ignores a partner saving its own', async () => {
    const saved = await save({ pan: PAN.toLowerCase() })
    await expect(save({ kind: 'agency', name: 'Z', pan: PAN })).rejects.toMatchObject({ code: 'already-exists' })
    await expect(save({ id: saved.id, version: 1, pan: PAN })).resolves.toMatchObject({ version: 2 })
  })
  it('editing into a PAN or name that is taken is refused and changes nothing', async () => {
    await save({ name: 'First', pan: PAN })
    const second = await save({ name: 'Second', pan: OTHER_PAN })
    for (const bad of [{ name: 'Second', pan: PAN }, { name: 'first', pan: OTHER_PAN }]) await expect(save({ id: second.id, version: 1, ...bad })).rejects.toMatchObject({ code: 'already-exists' })
    expect(partner(second.id)).toMatchObject({ name: 'Second', pan: OTHER_PAN, version: 1 })
  })
  it('a released PAN can be used again', async () => {
    const first = await save({ pan: PAN })
    await save({ id: first.id, version: 1, pan: '' })
    await expect(save({ name: 'Next', pan: PAN })).resolves.toMatchObject({ version: 1 })
  })
  it('blank tax ids never clash', async () => {
    expect(await outcomes([save({ name: 'A' }), save({ name: 'B' }), save({ kind: 'agency', name: 'C' })])).toEqual(['ok', 'ok', 'ok'])
  })
  it('refuses a second agency with the same name', async () => {
    await save({ kind: 'agency', name: 'Bright Media' })
    await expect(save({ kind: 'agency', name: 'bright media ' })).rejects.toMatchObject({ code: 'already-exists' })
  })
  it('refuses a new partner named like a migrated one that is not on the list', async () => {
    fake.docs.set('crm_partners/legacy', { kind: 'cp', name: 'Legacy Homes', status: 'active', listItemId: '', version: 1, archived: false, pan: '', gstin: '' })
    await expect(save({ name: 'Legacy Homes' })).rejects.toMatchObject({ code: 'already-exists' })
  })
})

describe('version check', () => {
  it('two editors of the same version: one wins, the other must reload', async () => {
    const saved = await save({})
    expect(await outcomes([save({ id: saved.id, version: 1, state: 'Goa' }), save({ id: saved.id, version: 1, state: 'Kerala' })])).toEqual(['aborted', 'ok'])
    expect(partner(saved.id).version).toBe(2)
  })
  it.each([undefined, null, '1', 0, 2])('save and archive refuse version %j', async version => {
    const saved = await save({})
    await expect(save({ id: saved.id, version })).rejects.toMatchObject({ code: 'aborted' })
    await expect(archive(saved.id, version)).rejects.toMatchObject({ code: 'aborted' })
  })
  it('an unknown partner is not found, not created', async () => {
    await expect(save({ id: 'ghost', version: 1 })).rejects.toMatchObject({ code: 'not-found' })
    await expect(archive('ghost', 1)).rejects.toMatchObject({ code: 'not-found' })
    expect(partners()).toEqual([])
  })
})

describe('archive and restore', () => {
  it('hides the list entry, blocks edits and files, and restores everything', async () => {
    await save({ name: 'Old Partner', pan: PAN })
    await archive('c-old111', 1)
    expect(partner('c-old111')).toMatchObject({ archived: true, archivedBy: 'acc@x.com', pan: PAN })
    expect(item('c-old111')!.active).toBe(false)
    await expect(save({ id: 'c-old111', version: 2, name: 'Old Partner' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(addFile('c-old111')).rejects.toMatchObject({ code: 'failed-precondition' })
    await archive('c-old111', 2, false)
    expect(partner('c-old111')).toMatchObject({ archived: false, status: 'active', version: 3 })
    expect(partner('c-old111').archivedBy).toBeUndefined()
    expect(item('c-old111')!.active).toBe(true)
  })
  it('restoring a partner still waiting does not make it active', async () => {
    const saved = await save({})
    await archive(saved.id, 1)
    await archive(saved.id, 2, false)
    expect(partner(saved.id).status).toBe('pending')
    expect(item(saved.id)!.active).toBe(false)
  })
  it('restoring two archived partners with one PAN at once lets one back', async () => {
    const first = await save({ name: 'One', pan: PAN })
    await archive(first.id, 1)
    const second = await save({ name: 'Two', pan: PAN })
    await archive(second.id, 1)
    expect(await outcomes([archive(first.id, 2, false), archive(second.id, 2, false)])).toEqual(['already-exists', 'ok'])
  })
  it('restoring refuses a name another partner took meanwhile', async () => {
    const old = await save({ kind: 'agency', name: 'Bright Media' })
    await archive(old.id, 1)
    await save({ kind: 'agency', name: 'Bright Media' })
    await expect(archive(old.id, 2, false)).rejects.toMatchObject({ code: 'already-exists' })
  })
})

describe('files', () => {
  it.each(['partners/other/a.pdf', '/partners/ID/a.pdf', 'partners/ID/../other/a.pdf', 'partners/ID/..', 'partners/IDX/a.pdf', 'Partners/ID/a.pdf', 'partners\\ID\\a.pdf', 'partners/ID\\..\\other\\a.pdf', 'gs://b/partners/ID/a.pdf', 'hr/ID/a.pdf', '', 7, null])('refuses the path %j', async path => {
    const { id } = await save({})
    await expect(addFile(id, { path: typeof path === 'string' ? path.replace('ID', id) : path })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(partner(id).kyc).toEqual([])
  })
  it('refuses the bare folder, which names no file', async () => {
    const { id } = await save({})
    await expect(addFile(id, { path: `partners/${id}/` })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it.each(['', '.', '..', 'a/b', '__x__', 5])('refuses the partner id %j', async id => {
    await expect(addFile(id as string)).rejects.toMatchObject({ code: 'invalid-argument' })
  })
  it('parallel uploads are all kept, in both fields', async () => {
    const { id } = await save({})
    await Promise.all([addFile(id), addFile(id, { path: `partners/${id}/b.pdf` }), addFile(id, { kind: 'agreement', path: `partners/${id}/c.pdf` })])
    expect(partner(id).kyc).toHaveLength(2)
    expect(partner(id).agreements).toHaveLength(1)
    expect(partner(id).version).toBe(4)
  })
  it('holds 200 files and refuses the next', async () => {
    const { id } = await save({})
    partner(id).kyc = Array.from({ length: 199 }, () => ({ docType: 'pan' }))
    await addFile(id)
    await expect(addFile(id)).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(partner(id).kyc).toHaveLength(200)
  })
})

describe('writing the list into crm_settings', () => {
  it('keeps every other key and moves updatedAt', async () => {
    const before = structuredClone(doc())
    await save({})
    expect({ ...doc(), lists: { ...doc().lists, channelPartners: [] } }).toEqual({ ...before, lists: { ...before.lists, channelPartners: [] } })
    expect(fake.docs.get(SETTINGS)!.updatedAt).not.toBe('old')
  })
  it('a settings save landing mid-transaction survives', async () => {
    fake.hooks.beforeCommit = () => {
      setDoc({ notes: 'edited', lists: { ...doc().lists, channelPartners: [...list(), { id: 'c-riv333', label: 'Rival', active: true }] } })
    }
    const saved = await save({})
    expect(fake.hooks.retries).toBe(1)
    expect(doc().notes).toBe('edited')
    expect(list().map(entry => entry.id)).toEqual(['c-old111', 'c-hid222', 'c-riv333', saved.id])
  })
  it('a settings save landing during approve or archive survives', async () => {
    const saved = await save({})
    fake.hooks.beforeCommit = () => setDoc({ notes: 'one' })
    await decideLast('approve')
    expect(doc().notes).toBe('one')
    fake.hooks.beforeCommit = () => setDoc({ notes: 'two' })
    await archive(saved.id, 2)
    expect(doc().notes).toBe('two')
    expect(item(saved.id)!.active).toBe(false)
  })
  it('works when the settings document does not exist yet', async () => {
    fake.docs.delete(SETTINGS)
    const saved = await save({})
    expect(list()).toMatchObject([{ id: saved.id, active: false }])
  })
  // The list holds at most 50 entries (MAX_ITEMS): one more must be refused, or kept; it may not vanish.
  it('a partner past the list limit is refused or stays on the list after approval', async () => {
    setDoc({ lists: { channelPartners: Array.from({ length: 50 }, (_, n) => ({ id: `c-full${n}`, label: `Partner ${n}`, active: true })) } })
    const saved = await save({}).catch(() => null)
    if (!saved) return
    await decideLast('approve')
    expect(partner(saved.id).status).toBe('active')
    expect(item(saved.id)).toMatchObject({ active: true })
  })
})

describe('expiry run', () => {
  const run = (instant: string) => runPartnerExpiry(fake.db, Date.parse(instant))
  const alertIds = () => [...fake.docs.keys()].filter(path => path.startsWith('notifications/partner-expiry')).map(path => path.split('/')[1])
  beforeEach(() => {
    fake.docs.set('crm_partners/p', { name: 'Acme', status: 'active', archived: false, reraExpiry: '2027-03-01', kyc: [], agreements: [] })
  })
  it('over a whole life alerts each admin exactly four times', async () => {
    let created = 0
    for (let day = Date.parse('2026-12-01T04:00:00Z'); day < Date.parse('2027-04-01'); day += 86_400_000) created += await runPartnerExpiry(fake.db, day)
    expect(created).toBe(4 * 3)
    for (const threshold of ['60', '30', '7', 'expired']) expect(alertIds().filter(id => id.includes(`-${threshold}-`))).toHaveLength(3)
  })
  it('counts days in IST: 60 days starts at 18:30 UTC the evening before', async () => {
    expect(await run('2026-12-30T18:29:59Z')).toBe(0)
    expect(await run('2026-12-30T18:30:00Z')).toBe(3)
  })
  it('the expiry day itself is not yet expired; the next IST day is', async () => {
    await run('2027-03-01T18:29:59Z')
    expect(alertIds().some(id => id.includes('expired'))).toBe(false)
    await run('2027-03-01T18:30:00Z')
    expect(alertIds().filter(id => id.includes('expired'))).toHaveLength(3)
  })
  it('a renewed date starts afresh, and reading an alert does not send it again', async () => {
    await run('2027-02-28T04:00:00Z')
    for (const id of alertIds()) fake.docs.get(`notifications/${id}`)!.read = true
    expect(await run('2027-02-28T05:00:00Z')).toBe(0)
    partner('p').reraExpiry = '2027-03-05'
    expect(await run('2027-02-28T06:00:00Z')).toBe(3)
  })
})
