import { beforeEach, describe, expect, it, vi } from 'vitest'
import { crmApprovalDecide, crmApprovalSubmit } from '../crmApprovals'
import { APPROVAL_TYPES, sanitizeApprovals } from '../crm/approvalsLib'
import { partnerArchive, partnerFileAdd, partnerSave } from './partners'
import { runPartnerExpiry } from './partnerExpiry'
import { DEFAULT_PARTNERS, partnerSettings } from './partnerSettingsLib'
import { expiryAlerts, parsePartner } from './partnersLib'

type Row = Record<string, any>
const fake = vi.hoisted(() => {
  const rows = new Map<string, Record<string, any>>()
  let auto = 0
  let queue: Promise<unknown> = Promise.resolve()
  const merge = (into: any, from: any): any => Object.fromEntries([...new Set([...Object.keys(into ?? {}), ...Object.keys(from)])].map(key => [key, !(key in from) ? into[key] : from[key] && typeof from[key] === 'object' && !Array.isArray(from[key]) ? merge(into?.[key], from[key]) : from[key]]))
  const snap = (path: string): any => ({ id: path.split('/').pop(), ref: doc(path), exists: rows.has(path), data: () => (rows.has(path) ? structuredClone(rows.get(path)) : undefined) })
  const doc = (path: string): any => ({
    path,
    id: path.split('/').pop(),
    get: async () => snap(path),
    set: async (data: Row, options?: { merge?: boolean }) => void rows.set(path, options?.merge ? merge(rows.get(path), data) : data),
    update: async (data: Row) => void rows.set(path, { ...rows.get(path), ...data }),
    create: async (data: Row) => {
      if (rows.has(path)) throw Object.assign(new Error('exists'), { code: 6 })
      rows.set(path, data)
    },
  })
  const collection = (name: string, filters: ((row: Row) => boolean)[] = []): any => ({
    query: true,
    doc: (id?: string) => doc(`${name}/${id ?? `auto${++auto}`}`),
    where: (field: string, op: string, value: any) => collection(name, [...filters, row => (op === 'in' ? value.includes(row[field]) : row[field] === value)]),
    get: async () => ({ docs: [...rows.keys()].filter(key => key.startsWith(`${name}/`) && filters.every(test => test(rows.get(key)!))).map(snap) }),
  })
  const tx = { get: (ref: any) => ref.get(), set: (ref: any, data: Row, options?: { merge?: boolean }) => void ref.set(data, options), update: (ref: any, data: Row) => void ref.update(data) }
  const db = {
    doc,
    collection,
    runTransaction: (work: (t: typeof tx) => Promise<unknown>) => {
      const next = queue.then(() => work(tx))
      queue = next.catch(() => {})
      return next
    },
  }
  return { rows, db }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }))

const run = <TResult = any>(fn: unknown, email: string, data: unknown) => (fn as { run: (value: object) => Promise<TResult> }).run({ data, auth: { uid: email, token: { email, email_verified: true } } })
const save = (data: object, who = 'acc@x.com') => run(partnerSave, who, { kind: 'cp', name: 'Acme Realty', ...data })
const partner = (id: string) => fake.rows.get(`crm_partners/${id}`)!
const list = () => fake.rows.get('shared_documents/crm_settings')!.doc.lists.channelPartners as Row[]
const approvals = () => [...fake.rows].filter(([key]) => key.startsWith('approvals/'))
const decide = (decision: string) => run(crmApprovalDecide, 'boss@x.com', { id: approvals().at(-1)![0].split('/')[1], decision })
const settings = (doc: object) => fake.rows.set('shared_documents/crm_settings', { doc, updatedAt: 'old' })
const PAN = 'ABCDE1234F'

beforeEach(() => {
  fake.rows.clear()
  settings({ lists: { channelPartners: [{ id: 'c-old111', label: 'Old Partner', active: true }] }, other: 'kept' })
  for (const [email, role] of [['boss@x.com', 'admin'], ['acc@x.com', 'accounts'], ['exec@x.com', 'executive']]) fake.rows.set(`allowlist/${email}`, { role })
})

describe('registering partners', () => {
  it('holds a newcomer until approved, then offers it on the lead form', async () => {
    const saved = await save({ pan: PAN })
    expect(saved).toMatchObject({ status: 'pending', version: 1 })
    expect(partner(saved.id)).toMatchObject({ listItemId: saved.id, status: 'pending', archived: false, kyc: [], agreements: [] })
    expect(list()).toMatchObject([{ id: 'c-old111' }, { id: saved.id, label: 'Acme Realty', active: false }])
    expect(approvals()).toHaveLength(1)
    expect(approvals()[0][1]).toMatchObject({ type: 'partner', subjectId: saved.id, status: 'pending', approverRoles: ['admin'] })
    expect(fake.rows.get('shared_documents/crm_settings')).toMatchObject({ doc: { other: 'kept' } })
    expect(fake.rows.get('shared_documents/crm_settings')!.updatedAt).not.toBe('old')
    await decide('approve')
    expect(partner(saved.id)).toMatchObject({ status: 'active', approvedBy: 'boss@x.com', version: 2 })
    expect(list()[1].active).toBe(true)
  })

  it('a rejection keeps it off the list, and saving again asks again', async () => {
    const saved = await save({})
    await decide('reject')
    expect(partner(saved.id).status).toBe('rejected')
    expect(list()[1].active).toBe(false)
    await expect(save({ id: saved.id, version: 2 })).resolves.toMatchObject({ status: 'pending' })
    expect(approvals()).toHaveLength(2)
  })

  it('does not double an open request, and refuses reduce and browser submits', async () => {
    const saved = await save({})
    await save({ id: saved.id, version: 1, state: 'Karnataka' })
    expect(approvals()).toHaveLength(1)
    await expect(decide('reduce')).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(run(crmApprovalSubmit, 'boss@x.com', { type: 'partner', subjectId: saved.id, amount: 0 })).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('is active at once when the admin turns approval off', async () => {
    settings({ partners: { approvalRequired: false } })
    const saved = await save({})
    expect(saved.status).toBe('active')
    expect(list()).toMatchObject([{ id: saved.id, active: true }])
    expect(approvals()).toEqual([])
  })

  it('keeps the id and stays active for a partner already on the list, however incomplete', async () => {
    const saved = await save({ name: 'old partner' })
    expect(saved).toEqual({ id: 'c-old111', status: 'active', version: 1 })
    expect(approvals()).toEqual([])
    expect(list()).toMatchObject([{ id: 'c-old111', active: true }])
    await expect(save({ name: 'Old Partner' })).rejects.toMatchObject({ code: 'already-exists' })
  })

  it('leaves a migrated partner with no list entry active when edited', async () => {
    fake.rows.set('crm_partners/legacy', { kind: 'cp', status: 'active', listItemId: '', version: 1, archived: false })
    await expect(save({ id: 'legacy', version: 1, name: 'Legacy' })).resolves.toMatchObject({ status: 'active' })
    expect(list()).toHaveLength(1)
  })

  it('keeps agencies off the channel partner list', async () => {
    const saved = await save({ kind: 'agency' })
    expect(partner(saved.id).listItemId).toBe('')
    expect(list()).toHaveLength(1)
  })

  it('refuses a second PAN, GSTIN or name, even in parallel', async () => {
    const results = await Promise.allSettled([save({ name: 'One', pan: PAN }), save({ name: 'Two', pan: PAN })])
    expect(results.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    await expect(save({ name: 'Three', gstin: `29${PAN}1Z5` })).resolves.toBeTruthy()
    await expect(save({ name: 'Four', gstin: `29${PAN}1Z5` })).rejects.toMatchObject({ code: 'already-exists' })
    await expect(save({ name: 'One', kind: 'cp' })).rejects.toMatchObject({ code: 'already-exists' })
  })

  it('refuses a stale edit, a changed kind, an unknown vendor and a role without the commission desk', async () => {
    const saved = await save({})
    await expect(save({ id: saved.id, version: 9 })).rejects.toMatchObject({ code: 'aborted' })
    await expect(save({ id: saved.id, version: 1, kind: 'agency' })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(save({ id: saved.id, version: 1, vendorId: 'nope' })).rejects.toMatchObject({ code: 'failed-precondition' })
    await expect(save({ name: 'X' }, 'exec@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('archives without deleting, and cannot be approved while archived', async () => {
    const saved = await save({ pan: PAN })
    await run(partnerArchive, 'acc@x.com', { id: saved.id, version: 1 })
    expect(partner(saved.id).archived).toBe(true)
    await expect(decide('approve')).rejects.toMatchObject({ code: 'failed-precondition' })
    const other = await save({ name: 'Takes the PAN', pan: PAN })
    await expect(run(partnerArchive, 'acc@x.com', { id: saved.id, version: 2, archived: false })).rejects.toMatchObject({ code: 'already-exists' })
    await run(partnerArchive, 'acc@x.com', { id: other.id, version: 1 })
    await expect(run(partnerArchive, 'acc@x.com', { id: saved.id, version: 2, archived: false })).resolves.toMatchObject({ archived: false, version: 3 })
  })
})

describe('files', () => {
  it('only adds versions, inside the partner folder, of a listed document type', async () => {
    const { id } = await save({})
    const file = { id, kind: 'kyc', docType: 'pan', name: 'PAN card', path: `partners/${id}/pan-1.pdf` }
    await run(partnerFileAdd, 'acc@x.com', file)
    await run(partnerFileAdd, 'acc@x.com', { ...file, path: `partners/${id}/pan-2.pdf` })
    expect(partner(id).kyc.map((entry: Row) => entry.path)).toEqual([`partners/${id}/pan-1.pdf`, `partners/${id}/pan-2.pdf`])
    for (const bad of [{ path: 'partners/other/x.pdf' }, { path: `partners/${id}/../x` }, { docType: 'nope' }, { expiresOn: '2027-02-30' }, { kind: 'x' }]) {
      await expect(run(partnerFileAdd, 'acc@x.com', { ...file, ...bad })).rejects.toMatchObject({ code: 'invalid-argument' })
    }
  })
})

describe('expiry alerts', () => {
  const row = { name: 'Acme', reraExpiry: '2027-01-20', kyc: [{ docType: 'pan', name: 'PAN', expiresOn: '2026-01-01' }, { docType: 'pan', name: 'PAN', expiresOn: '' }], agreements: [{ expiresOn: '2026-12-01' }] }

  it('alerts at the tightest threshold reached and once when expired, ignoring replaced files', () => {
    expect(expiryAlerts('p', row, [60, 30, 7], '2026-12-22').map(alert => alert.id)).toEqual(['partner-expiry-p-rera-2027-01-20-30', 'partner-expiry-p-agreement-2026-12-01-expired'])
    expect(expiryAlerts('p', row, [7], '2026-12-22')).toHaveLength(1)
  })

  it('tells each admin once, for active partners only', async () => {
    fake.rows.set('crm_partners/a', { ...row, status: 'active' })
    fake.rows.set('crm_partners/b', { ...row, status: 'active', archived: true })
    fake.rows.set('crm_partners/c', { ...row, status: 'pending' })
    const now = Date.parse('2026-12-22T04:00:00Z')
    expect(await runPartnerExpiry(fake.db as never, now)).toBe(4)
    expect(await runPartnerExpiry(fake.db as never, now)).toBe(0)
  })
})

describe('settings and input', () => {
  it('falls back to the defaults and keeps admin values', () => {
    expect(partnerSettings(undefined)).toEqual(DEFAULT_PARTNERS)
    expect(partnerSettings({ approvalRequired: 'no', alertDays: 'x', kycDocs: 3 })).toEqual(DEFAULT_PARTNERS)
    expect(partnerSettings({ approvalRequired: false, alertDays: [5, 90, 5, -1], kycDocs: [] })).toEqual({ approvalRequired: false, alertDays: [90, 5], kycDocs: [], protectionDays: 60, maskPortalPhones: false, firstPartnerApproval: true })
  })

  it('registers the approval type without changing the built-in ones', () => {
    expect(APPROVAL_TYPES).toHaveLength(10)
    expect(sanitizeApprovals(undefined).chains.partner).toEqual([{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }])
  })

  it('needs only a name and kind, and checks tax ids', () => {
    expect(parsePartner({ kind: 'cp', name: 'A' })).toMatchObject({ pan: '', gstin: '', reraExpiry: '' })
    for (const bad of [{ pan: 'x' }, { gstin: 'x' }, { pan: PAN, gstin: '29ZZZZZ9999Z1Z5' }, { name: ' ' }, { kind: 'x' }]) expect(() => parsePartner({ kind: 'cp', name: 'A', ...bad })).toThrow()
  })
})
