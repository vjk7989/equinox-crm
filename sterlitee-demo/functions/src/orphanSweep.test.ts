import { describe, expect, it, vi } from 'vitest'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: class extends Error {}, onCall: (handler: unknown) => handler }))

import { sanitizeAssign } from './crm/assignLib'
import { orphanEmails, planOrphans } from './orphanSweep'

const access = { doc: { users: [
  { name: 'Ann', email: 'ann@x.com', roleId: 'executive', status: 'Active' },
  { name: 'Bob', email: 'bob@x.com', roleId: 'executive', status: 'Invited' },
  { name: 'Gone', email: 'gone@x.com', roleId: 'executive', status: 'Deactivated' },
  { name: 'Boss', email: 'boss@x.com', roleId: 'admin', status: 'Active' },
], overrides: {}, removed: ['left@x.com'] } }
const lead = (id: string, execEmail: string, extra: Record<string, unknown> = {}) => ({ id, data: { status: 'new', exec: '', execEmail, ...extra } })
const rr = (names: string[]) => async (pointer: number) => ({ exec: names[pointer % names.length], nextIndex: pointer + 1 })
const emailOf = (name: string) => `${name.toLowerCase()}@x.com`

describe('orphanEmails', () => {
  it('collects admins, deactivated and removed, but not Invited or Active executives', () => {
    expect([...orphanEmails(access, ['info@x.com'])].sort()).toEqual(['boss@x.com', 'gone@x.com', 'info@x.com', 'left@x.com'])
  })
})

describe('planOrphans', () => {
  const orphans = orphanEmails(access, ['info@x.com'])
  const finals = new Set(['lost'])
  it('spreads orphan leads round robin and advances the pointer once per lead', async () => {
    const leads = [lead('L3', 'info@x.com'), lead('L1', 'boss@x.com'), lead('L2', 'gone@x.com'), lead('L4', 'info@x.com')]
    const { moves, nextIndex } = await planOrphans(leads, orphans, finals, rr(['Ann', 'Bob']), 5, emailOf)
    expect(moves.map(move => [move.id, move.to])).toEqual([['L1', 'Bob'], ['L2', 'Ann'], ['L3', 'Bob'], ['L4', 'Ann']])
    expect(nextIndex).toBe(9)
  })
  it('leaves final, archived and active-exec leads alone', async () => {
    const leads = [lead('A', 'info@x.com', { status: 'lost' }), lead('B', 'info@x.com', { archived: true }), lead('C', 'ann@x.com'), lead('D', 'bob@x.com')]
    const { moves, nextIndex } = await planOrphans(leads, orphans, finals, rr(['Ann']), 0, emailOf)
    expect(moves).toEqual([])
    expect(nextIndex).toBe(0)
  })
  it('catches a lead held by the name Admin with no email', async () => {
    const { moves } = await planOrphans([lead('X', '', { exec: 'Admin' })], orphans, finals, rr(['Ann']), 0, emailOf)
    expect(moves.map(move => move.id)).toEqual(['X'])
  })
  it('is idempotent once the leads are re-owned, and stops when nobody can take them', async () => {
    const first = await planOrphans([lead('L1', 'info@x.com')], orphans, finals, rr(['Ann']), 0, emailOf)
    const after = [lead('L1', first.moves[0].toEmail)]
    expect((await planOrphans(after, orphans, finals, rr(['Ann']), first.nextIndex, emailOf)).moves).toEqual([])
    expect((await planOrphans([lead('L1', 'info@x.com')], orphans, finals, async p => ({ exec: '', nextIndex: p }), 0, emailOf)).moves).toEqual([])
  })
})

describe('reclaimOrphans setting', () => {
  it('defaults on, and false is kept', () => {
    expect(sanitizeAssign(undefined).reclaimOrphans).toBe(true)
    expect(sanitizeAssign({ reclaimOrphans: false }).reclaimOrphans).toBe(false)
    expect(sanitizeAssign({ reclaimOrphans: 'no' }).reclaimOrphans).toBe(true)
  })
})
