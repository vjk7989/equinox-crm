import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { chooseAssignee } from './assignStore'

// Phase 2b: intake owner choice; weighted when on, round-robin when off or when anything throws.
type Data = Record<string, unknown>
const docs = new Map<string, Data>()
const broken = new Set<string>()
const snap = (path: string) => ({ id: path.split('/').pop()!, exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
const db = {
  doc: (path: string) => ({ get: async () => { if (broken.has(path)) throw new Error('unavailable'); return snap(path) } }),
  collection: (name: string) => ({ get: async () => { if (broken.has(name)) throw new Error('unavailable'); return { docs: [...docs.keys()].filter(path => path.startsWith(`${name}/`)).sort().map(snap) } } }),
} as unknown as Firestore

const NOW = new Date('2026-12-19T12:00:00.000Z')
const recent = new Date(NOW.getTime() - 86_400_000).toISOString()
const ACCESS = { doc: { users: [
  { name: 'Ravi', email: 'ravi@x.com', roleId: 'executive' },
  { name: 'Meera', email: 'meera@x.com', roleId: 'executive' },
  { name: 'Asha', email: 'asha@x.com', roleId: 'accounts' },
] } }
const leads = (exec: string, count: number, status = 'new') => { for (let index = 0; index < count; index++) docs.set(`crm_leads/${exec}${index}${status}`, { exec, status, created: recent }) }
const none = new Set<string>()

beforeEach(() => {
  docs.clear()
  broken.clear()
  docs.set('shared_documents/lead_settings', { doc: { statuses: [{ id: 'new' }, { id: 'sm-sold', isFinal: true }, { id: 'sm-lost', isFinal: true }] } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('chooseAssignee', () => {
  it('weighted: the lighter-loaded person wins over the rotation turn', async () => {
    leads('Ravi', 5)
    leads('Meera', 1)
    expect(await chooseAssignee(db, ['Ravi', 'Meera'], 0, none, ACCESS, NOW)).toEqual({ exec: 'Meera', nextIndex: 2 })
  })
  it('final-status leads are not open workload', async () => {
    leads('Ravi', 5, 'sm-lost')
    leads('Meera', 1)
    expect((await chooseAssignee(db, ['Ravi', 'Meera'], 1, none, ACCESS, NOW)).exec).toBe('Ravi')
  })
  it('an ineligible role is passed over while an eligible person exists', async () => {
    leads('Ravi', 9)
    expect((await chooseAssignee(db, ['Asha', 'Ravi'], 0, none, ACCESS, NOW)).exec).toBe('Ravi')
  })
  it('weighting off: plain round-robin, skipping away people', async () => {
    docs.set('shared_documents/crm_settings', { doc: { assignment: { enabled: false } } })
    leads('Ravi', 9)
    expect(await chooseAssignee(db, ['Ravi', 'Meera'], 0, new Set(['Meera']), ACCESS, NOW)).toEqual({ exec: 'Ravi', nextIndex: 1 })
  })
  it('falls back to round-robin when reading the settings throws', async () => {
    broken.add('shared_documents/crm_settings')
    expect(await chooseAssignee(db, ['Ravi', 'Meera'], 1, none, ACCESS, NOW)).toEqual({ exec: 'Meera', nextIndex: 2 })
  })
  it('falls back to round-robin when reading the leads throws', async () => {
    broken.add('crm_leads')
    expect(await chooseAssignee(db, ['Ravi', 'Meera'], 3, new Set(['Meera']), ACCESS, NOW)).toEqual({ exec: 'Ravi', nextIndex: 5 })
  })
  it('falls back to round-robin when the access doc is junk', async () => {
    await expect(chooseAssignee(db, ['Ravi'], 0, none, 'junk', NOW)).resolves.toEqual({ exec: 'Ravi', nextIndex: 1 })
  })
  it('no assignees: nobody, pointer kept', async () => {
    expect(await chooseAssignee(db, [], 4, none, ACCESS, NOW)).toEqual({ exec: '', nextIndex: 4 })
    expect(await chooseAssignee(db, undefined, undefined, none, ACCESS, NOW)).toEqual({ exec: '', nextIndex: 0 })
    expect(await chooseAssignee(db, ['', 7, null], 2, none, ACCESS, NOW)).toEqual({ exec: '', nextIndex: 2 })
  })
  it('a junk pointer (negative, text, fraction) is treated as a whole number from 0', async () => {
    expect((await chooseAssignee(db, ['Ravi', 'Meera'], -2, none, ACCESS, NOW)).exec).toBe('Ravi')
    expect((await chooseAssignee(db, ['Ravi', 'Meera'], '1', none, ACCESS, NOW)).exec).toBe('Ravi')
    expect(await chooseAssignee(db, ['Ravi', 'Meera'], 1.7, none, ACCESS, NOW)).toEqual({ exec: 'Meera', nextIndex: 2 })
  })
  it('one eligible person gets every lead', async () => {
    leads('Ravi', 50)
    expect((await chooseAssignee(db, ['Ravi'], 0, none, ACCESS, NOW)).exec).toBe('Ravi')
  })
  // AC: away/leave people are excluded from the weighted pick.
  it('an away person with no open load and a strong 90-day record is not chosen over an available one', async () => {
    leads('Ravi', 10)
    leads('Meera', 3, 'sm-sold')
    expect((await chooseAssignee(db, ['Ravi', 'Meera'], 0, new Set(['Meera']), ACCESS, NOW)).exec).toBe('Ravi')
  })
  it('everyone away still assigns someone', async () => {
    expect((await chooseAssignee(db, ['Ravi', 'Meera'], 0, new Set(['Ravi', 'Meera']), ACCESS, NOW)).exec).toBeTruthy()
  })
  it('names match leads across case and spaces', async () => {
    leads(' ravi ', 5)
    expect((await chooseAssignee(db, ['Ravi', 'Meera'], 0, none, ACCESS, NOW)).exec).toBe('Meera')
  })
})
