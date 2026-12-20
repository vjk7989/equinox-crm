import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: vi.fn() }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: unknown) => handler }))
vi.mock('firebase-functions/v2/https', () => ({ HttpsError: class extends Error { constructor(public code: string, message: string) { super(message) } }, onCall: (handler: unknown) => handler }))

import { getFirestore } from 'firebase-admin/firestore'
import { sanitizeAssign } from './crm/assignLib'
import { planLeadChange, staggerDue, type StatusRule } from './crm/leadTriggersLib'
import { DEFAULT_FOLLOW_UP_WINDOW, sanitizeFollowUpWindow, sanitizeScheduling, type FollowUpWindow } from './crm/schedulingLib'
import { orphanEmails, orphanLeadSweep, orphanSweepDryRun, planOrphans, ORPHAN_REASON } from './orphanSweep'

type Row = Record<string, unknown>
type Store = Record<string, Row>

// In-memory Firestore: enough for plan/apply. Transactions read the live store, so a second sweep sees the first one's writes.
function fakeDb(store: Store) {
  let auto = 0
  const snap = (path: string) => ({ id: path.split('/').pop() as string, exists: path in store, data: () => (path in store ? structuredClone(store[path]) : undefined) })
  const transactions = { count: 0 }
  const db = {
    transactions,
    doc: (path: string) => ({ path, get: async () => snap(path), set: async (data: Row, options?: { merge?: boolean }) => { store[path] = options?.merge ? { ...store[path], ...data } : data } }),
    collection: (name: string) => ({
      get: async () => ({ docs: Object.keys(store).filter(path => path.startsWith(`${name}/`) && path.split('/').length === 2).sort().map(snap) }),
      doc: (id?: string) => ({ path: `${name}/${id ?? `auto-${++auto}`}` }),
    }),
    runTransaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      transactions.count++
      return fn({
        get: async (ref: { path: string }) => snap(ref.path),
        update: (ref: { path: string }, data: Row) => { store[ref.path] = { ...store[ref.path], ...data } },
        create: (ref: { path: string }, data: Row) => { store[ref.path] = data },
      })
    },
  }
  return db
}

const accessDoc = { doc: { users: [
  { name: 'Ann', email: 'ann@x.com', roleId: 'executive', status: 'Active' },
  { name: 'Bob', email: 'bob@x.com', roleId: 'executive', status: 'Invited' },
  { name: 'Gone', email: 'Gone@X.com', roleId: 'executive', status: 'Deactivated' },
  { name: 'Boss', email: 'boss@x.com', roleId: 'admin', status: 'Active' },
  { name: 'Ovr', email: 'ovr@x.com', roleId: 'executive', status: 'Active' },
], overrides: { 'ovr@x.com': { status: 'Deactivated' } }, removed: ['Left@X.com'] } }

function baseStore(extra: Store = {}, assignment: Row = { enabled: false }, assignees: unknown = ['Ann', 'Bob']): Store {
  return {
    'shared_documents/crm_settings': { doc: { assignment, website: { assignees } } },
    'shared_documents/access': structuredClone(accessDoc) as Row,
    'shared_documents/lead_settings': { doc: { statuses: [{ id: 'new' }, { id: 'lost', isFinal: true }, { id: 'sm-sold', isFinal: true }] } },
    'integrations/website': { nextIndex: 0 },
    'allowlist/root@x.com': { role: 'admin' },
    'allowlist/ann@x.com': { role: 'executive' },
    ...extra,
  }
}
const leadDoc = (execEmail: string, extra: Row = {}): Row => ({ status: 'new', exec: '', execEmail, ...extra })
const leadsOf = (store: Store) => Object.fromEntries(Object.entries(store).filter(([path]) => path.startsWith('crm_leads/')).map(([path, data]) => [path.slice(10), data.execEmail]))
const useDb = (store: Store) => { const db = fakeDb(store); vi.mocked(getFirestore).mockReturnValue(db as never); return db }
const sweep = orphanLeadSweep as unknown as () => Promise<void>
const dryRun = orphanSweepDryRun as unknown as (request: { auth?: { token: Row } }) => Promise<{ enabled: boolean; moves: { id: string; to: string }[] }>

beforeEach(() => vi.mocked(getFirestore).mockReset())

describe('orphanEmails edges', () => {
  it('matches owner/admin emails case-insensitively and includes removed, deactivated and override-deactivated users', () => {
    const out = orphanEmails(accessDoc, [' ROOT@X.com '])
    expect([...out].sort()).toEqual(['boss@x.com', 'gone@x.com', 'left@x.com', 'ovr@x.com', 'root@x.com'])
  })
  it('an override can re-activate: an override status wins over the user status', () => {
    const access = { doc: { users: [{ email: 'a@x.com', roleId: 'executive', status: 'Deactivated' }], overrides: { 'a@x.com': { status: 'Active' } } } }
    expect(orphanEmails(access).has('a@x.com')).toBe(false)
  })
  it('null, empty or malformed access documents give an empty set (no crash)', () => {
    for (const doc of [null, undefined, {}, { doc: null }, { doc: { users: 'x', overrides: 5, removed: {} } }, { doc: { users: [null, { email: 3 }] } }]) expect(orphanEmails(doc).size).toBe(0)
  })
})

describe('planOrphans edges', () => {
  const orphans = orphanEmails(accessDoc, ['root@x.com'])
  const rr = (names: string[]) => vi.fn(async (pointer: number) => ({ exec: names[pointer % names.length], nextIndex: pointer + 1 }))
  const emailOf = (name: string) => (name ? `${name.toLowerCase()}@x.com` : '')
  const lead = (id: string, execEmail: string, extra: Row = {}) => ({ id, data: leadDoc(execEmail, extra) })

  it('owner email on the lead is matched case-insensitively and with spaces', async () => {
    const { moves } = await planOrphans([lead('A', ' BOSS@X.COM '), lead('B', 'Gone@x.com')], orphans, new Set(), rr(['Ann']), 0, emailOf)
    expect(moves.map(move => move.id)).toEqual(['A', 'B'])
  })
  it('"Admin" name with no email is held; "Admin" with an exec email is not; another name with no email is not', async () => {
    const leads = [lead('X', '', { exec: ' admin ' }), lead('Y', 'ann@x.com', { exec: 'Admin' }), lead('Z', '', { exec: 'Ann' }), lead('W', '', { exec: '' })]
    const { moves } = await planOrphans(leads, orphans, new Set(), rr(['Ann']), 0, emailOf)
    expect(moves.map(move => move.id)).toEqual(['X'])
    expect(moves[0].from).toBe(' admin ')
  })
  it('removed and deactivated owners are reclaimed; Invited and Active execs are not', async () => {
    const leads = [lead('R', 'left@x.com'), lead('D', 'gone@x.com'), lead('O', 'ovr@x.com'), lead('I', 'bob@x.com'), lead('A', 'ann@x.com')]
    const { moves } = await planOrphans(leads, orphans, new Set(), rr(['Ann']), 0, emailOf)
    expect(moves.map(move => move.id).sort()).toEqual(['D', 'O', 'R'])
  })
  it('archived (true or 1) and final-status leads are skipped and take no pick', async () => {
    const pick = rr(['Ann'])
    const leads = [lead('A1', 'boss@x.com', { archived: true }), lead('A2', 'boss@x.com', { archived: 1 }), lead('F', 'boss@x.com', { status: 'lost' })]
    const { moves, nextIndex } = await planOrphans(leads, orphans, new Set(['lost']), pick, 3, emailOf)
    expect(moves).toEqual([])
    expect(nextIndex).toBe(3)
    expect(pick).not.toHaveBeenCalled()
  })
  it('the pointer advances exactly once per moved lead and wraps round robin', async () => {
    const pick = rr(['Ann', 'Bob'])
    const leads = Array.from({ length: 5 }, (_, i) => lead(`L${i}`, 'boss@x.com'))
    const { moves, nextIndex } = await planOrphans(leads, orphans, new Set(), pick, 7, emailOf)
    expect(pick.mock.calls.map(call => call[0])).toEqual([7, 8, 9, 10, 11])
    expect(nextIndex).toBe(12)
    expect(moves.map(move => move.to)).toEqual(['Bob', 'Ann', 'Bob', 'Ann', 'Bob'])
  })
  it('an empty assignee pick leaves every lead where it is and keeps the pointer', async () => {
    const { moves, nextIndex } = await planOrphans([lead('L', 'boss@x.com'), lead('M', 'boss@x.com')], orphans, new Set(), async pointer => ({ exec: '', nextIndex: pointer }), 4, emailOf)
    expect(moves).toEqual([])
    expect(nextIndex).toBe(4)
  })
  it('never hands a lead to another orphan or to a name with no email', async () => {
    expect((await planOrphans([lead('L', 'boss@x.com')], orphans, new Set(), rr(['Gone']), 0, emailOf)).moves).toEqual([])
    expect((await planOrphans([lead('L', 'boss@x.com')], orphans, new Set(), rr(['Ann']), 0, () => '')).moves).toEqual([])
  })
  it('order is by lead id, so the plan is deterministic', async () => {
    const leads = [lead('c', 'boss@x.com'), lead('a', 'boss@x.com'), lead('b', 'boss@x.com')]
    const first = await planOrphans(leads, orphans, new Set(), rr(['Ann', 'Bob']), 0, emailOf)
    const second = await planOrphans([...leads].reverse(), orphans, new Set(), rr(['Ann', 'Bob']), 0, emailOf)
    expect(first).toEqual(second)
    expect(first.moves.map(move => move.id)).toEqual(['a', 'b', 'c'])
  })
  it('no leads: no picks, pointer unchanged', async () => {
    const pick = rr(['Ann'])
    expect(await planOrphans([], orphans, new Set(), pick, 2, emailOf)).toEqual({ moves: [], nextIndex: 2 })
    expect(pick).not.toHaveBeenCalled()
  })
})

describe('orphanLeadSweep (scheduled, on a fake Firestore)', () => {
  it('moves admin/owner/deactivated leads round robin, writes the reason, and advances the stored pointer once per lead', async () => {
    const store = baseStore({
      'crm_leads/L1': leadDoc('info@sterlitee.com', { exec: 'Admin' }), 'crm_leads/L2': leadDoc('root@x.com'), 'crm_leads/L3': leadDoc('gone@x.com'),
      'crm_leads/L4': leadDoc('ann@x.com'), 'crm_leads/L5': leadDoc('boss@x.com', { status: 'lost' }), 'crm_leads/L6': leadDoc('boss@x.com', { archived: true }),
    })
    useDb(store)
    await sweep()
    expect(leadsOf(store)).toEqual({ L1: 'ann@x.com', L2: 'bob@x.com', L3: 'ann@x.com', L4: 'ann@x.com', L5: 'boss@x.com', L6: 'boss@x.com' })
    expect(store['crm_leads/L2']).toMatchObject({ exec: 'Bob', updatedBy: 'system:orphan-sweep' })
    expect(store['integrations/website'].nextIndex).toBe(3)
    const logs = Object.entries(store).filter(([path]) => path.startsWith('lead_activities/')).map(([, data]) => data)
    expect(logs).toHaveLength(3)
    expect(logs.every(log => String(log.body).includes(ORPHAN_REASON))).toBe(true)
  })
  it('reclaimOrphans:false does nothing at all (no transaction, no pointer write)', async () => {
    const store = baseStore({ 'crm_leads/L1': leadDoc('root@x.com') }, { enabled: false, reclaimOrphans: false })
    const db = useDb(store)
    await sweep()
    expect(leadsOf(store)).toEqual({ L1: 'root@x.com' })
    expect(db.transactions.count).toBe(0)
    expect(store['integrations/website']).toEqual({ nextIndex: 0 })
    expect(sanitizeAssign({ reclaimOrphans: 0 }).reclaimOrphans).toBe(true)
  })
  for (const [label, assignees] of [['empty list', []], ['no list', null], ['only orphans', ['Gone', 'Boss']], ['unknown names', ['Nobody']]] as const) {
    it(`no eligible assignee (${label}) leaves leads owned as they are, never unassigned`, async () => {
      const store = baseStore({ 'crm_leads/L1': leadDoc('root@x.com', { exec: 'Root' }) }, { enabled: false }, assignees)
      const db = useDb(store)
      await sweep()
      expect(store['crm_leads/L1']).toMatchObject({ exec: 'Root', execEmail: 'root@x.com' })
      expect(db.transactions.count).toBe(0)
    })
  }
  it('a second run right after is a no-op', async () => {
    const store = baseStore({ 'crm_leads/L1': leadDoc('root@x.com'), 'crm_leads/L2': leadDoc('gone@x.com') })
    useDb(store)
    await sweep()
    const after = structuredClone(store)
    await sweep()
    expect(store).toEqual(after)
  })
  it('two concurrent runs do not double-move a lead or log it twice', async () => {
    const store = baseStore({ 'crm_leads/L1': leadDoc('root@x.com'), 'crm_leads/L2': leadDoc('root@x.com') })
    useDb(store)
    await Promise.all([sweep(), sweep()])
    expect(leadsOf(store)).toEqual({ L1: 'ann@x.com', L2: 'bob@x.com' })
    expect(Object.keys(store).filter(path => path.startsWith('lead_activities/'))).toHaveLength(2)
    expect(store['integrations/website'].nextIndex).toBe(2)
  })
  it('a lead handed to an exec between plan and write is not taken back', async () => {
    const store = baseStore({ 'crm_leads/L1': leadDoc('root@x.com') })
    const db = useDb(store)
    const original = db.runTransaction
    db.runTransaction = async fn => { store['crm_leads/L1'] = leadDoc('bob@x.com', { exec: 'Bob' }); return original(fn) }
    await sweep()
    expect(store['crm_leads/L1']).toMatchObject({ execEmail: 'bob@x.com' })
    expect(Object.keys(store).some(path => path.startsWith('lead_activities/'))).toBe(false)
  })
  // BUG (race, low): the in-transaction re-check tests archived and held, but not final, so a lead closed meanwhile is still reassigned.
  it('a lead that became final between plan and write is not reassigned', async () => {
    const store = baseStore({ 'crm_leads/L1': leadDoc('root@x.com') })
    const db = useDb(store)
    const original = db.runTransaction
    db.runTransaction = async fn => { store['crm_leads/L1'] = { ...store['crm_leads/L1'], status: 'lost' }; return original(fn) }
    await sweep()
    expect(store['crm_leads/L1'].execEmail).toBe('root@x.com')
  })
})

describe('orphanSweepDryRun callable (admin only, writes nothing)', () => {
  const token = (email: string, verified = true) => ({ auth: { token: { email, email_verified: verified } } })
  const denied = [['no auth', {}], ['unverified admin', token('root@x.com', false)], ['executive', token('ann@x.com')], ['unknown user', token('who@x.com')], ['blank email', token('')]] as const
  for (const [label, request] of denied) {
    it(`rejects: ${label}`, async () => {
      const store = baseStore({ 'crm_leads/L1': leadDoc('root@x.com') })
      useDb(store)
      await expect(dryRun(request as never)).rejects.toThrow(/Admins only/)
    })
  }
  it('allowlist admin (any case) and the owner get the plan; ids and names only; nothing written', async () => {
    const store = baseStore({ 'crm_leads/L1': leadDoc('root@x.com', { name: 'Ann Customer', phone: '9876500001' }) })
    const db = useDb(store)
    const before = structuredClone(store)
    for (const email of [' ROOT@x.com', 'info@sterlitee.com']) {
      const result = await dryRun(token(email))
      expect(result).toEqual({ enabled: true, moves: [{ id: 'L1', to: 'Ann' }] })
    }
    expect(store).toEqual(before)
    expect(db.transactions.count).toBe(0)
  })
})

describe('followUpWindow sanitize', () => {
  it('bad windows fall back to the defaults as a whole', () => {
    const bad: unknown[] = [null, undefined, 'x', [], { startHour: 18, endHour: 10, slotMinutes: 20 }, { startHour: 10, endHour: 10, slotMinutes: 20 }, { startHour: '10:00', endHour: 18, slotMinutes: 20 }, { startHour: 10, endHour: 18, slotMinutes: 0 }, { startHour: 10, endHour: 18, slotMinutes: 4 }, { startHour: 10, endHour: 18, slotMinutes: 241 }, { startHour: -1, endHour: 18, slotMinutes: 20 }, { startHour: 10, endHour: 25, slotMinutes: 20 }, { startHour: 10, endHour: 11, slotMinutes: 61 }, { startHour: Number.NaN, endHour: 18, slotMinutes: 20 }, { startHour: 9.5, endHour: 18, slotMinutes: 20 }, { endHour: 18, slotMinutes: 20 }]
    for (const raw of bad) expect(sanitizeFollowUpWindow(raw), JSON.stringify(raw)).toEqual(DEFAULT_FOLLOW_UP_WINDOW)
    expect(sanitizeScheduling({ followUpWindow: { startHour: 18, endHour: 10, slotMinutes: 20 } }).followUpWindow).toEqual(DEFAULT_FOLLOW_UP_WINDOW)
  })
  it('limits are inclusive on the valid side', () => {
    expect(sanitizeFollowUpWindow({ startHour: 0, endHour: 24, slotMinutes: 240 })).toEqual({ startHour: 0, endHour: 24, slotMinutes: 240 })
    expect(sanitizeFollowUpWindow({ startHour: 10, endHour: 11, slotMinutes: 60 })).toEqual({ startHour: 10, endHour: 11, slotMinutes: 60 })
    expect(sanitizeFollowUpWindow({ startHour: 23, endHour: 24, slotMinutes: 5 })).toEqual({ startHour: 23, endHour: 24, slotMinutes: 5 })
  })
})

describe('staggerDue / planLeadChange edges', () => {
  const ist = (date: Date) => { const local = new Date(date.getTime() + 330 * 60_000); return { date: local.toISOString().slice(0, 10), minutes: local.getUTCHours() * 60 + local.getUTCMinutes() } }
  const inside = (date: Date, window: FollowUpWindow = DEFAULT_FOLLOW_UP_WINDOW) => { const { minutes } = ist(date); return minutes >= window.startHour * 60 && minutes < window.endHour * 60 }
  const ids = (count: number) => Array.from({ length: count }, (_, i) => `L-RP-${(i * 2654435761 >>> 0).toString(16).padStart(10, '0')}`)
  const rules: StatusRule[] = [{ id: 'pre-rnr', isFinal: false, followUp: { kind: 'call', dueInHours: 24 } }, { id: 'pre-cb', isFinal: false, followUp: { kind: 'task', dueInHours: 1 } }]

  it('is deterministic per lead id and time', () => {
    const due = new Date('2026-12-21T06:00:00Z')
    for (const id of ids(20)) expect(staggerDue(due, id).toISOString()).toBe(staggerDue(new Date(due), id).toISOString())
  })
  it('every due time falls inside the window, for any time of day (every 7 minutes over 24 h)', () => {
    const windows: FollowUpWindow[] = [DEFAULT_FOLLOW_UP_WINDOW, { startHour: 9, endHour: 21, slotMinutes: 45 }, { startHour: 10, endHour: 11, slotMinutes: 60 }, { startHour: 0, endHour: 24, slotMinutes: 240 }, { startHour: 23, endHour: 24, slotMinutes: 5 }]
    for (const window of windows) {
      for (let minute = 0; minute < 1440; minute += 7) {
        const due = new Date(Date.UTC(2026, 11, 21, 0, minute) - 330 * 60_000)
        for (const id of ids(5)) {
          const out = staggerDue(due, id, window)
          expect(inside(out, window), `${JSON.stringify(window)} ${due.toISOString()} ${id}`).toBe(true)
          expect(out.getTime() - due.getTime()).toBeLessThan(2 * 86_400_000)
        }
      }
    }
  })
  it('a burst of 100 leads in the same second spreads over many slots, none over-stacked', () => {
    const at = new Date('2026-12-21T05:05:18.000Z')
    const dues = ids(100).map(id => String(planLeadChange({ status: 'x' }, { status: 'pre-rnr' }, id, rules, at).task?.data.start))
    const counts = new Map<string, number>()
    for (const due of dues) { expect(inside(new Date(due))).toBe(true); counts.set(due, (counts.get(due) ?? 0) + 1) }
    expect(counts.size).toBeGreaterThanOrEqual(18)
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(12)
  })
  it('a change after 18:00 IST rolls to the next day\'s window', () => {
    const at = new Date('2026-12-21T13:00:00Z') // 18:30 IST Monday
    for (const id of ids(30)) {
      const start = new Date(String(planLeadChange({ status: 'x' }, { status: 'pre-cb' }, id, rules, at).task?.data.start))
      expect(ist(start).date).toBe('2026-12-22')
      expect(inside(start)).toBe(true)
    }
  })
  it('exactly 18:00 IST is outside (rolls); 17:59 stays the same day or overflows into the next window', () => {
    const at18 = staggerDue(new Date('2026-12-21T12:30:00Z'), 'L-1')
    expect(ist(at18).date).toBe('2026-12-22')
    const at1759 = staggerDue(new Date('2026-12-21T12:29:00Z'), 'L-1')
    expect(inside(at1759)).toBe(true)
    const at10 = staggerDue(new Date('2026-12-21T04:30:00Z'), 'L-1')
    expect(ist(at10).date).toBe('2026-12-21')
  })
  it('a malformed window passed straight in (zero slot) does not throw or produce an invalid date', () => {
    const out = staggerDue(new Date('2026-12-21T06:00:00Z'), 'L-1', { startHour: 10, endHour: 18, slotMinutes: 0 })
    expect(Number.isFinite(out.getTime())).toBe(true)
  })
  it('the task id is unchanged by the stagger, so trigger replays dedupe', () => {
    const at = new Date('2026-12-21T05:05:18.000Z')
    const a = planLeadChange({ status: 'x' }, { status: 'pre-rnr' }, 'L-1', rules, at, { startHour: 10, endHour: 18, slotMinutes: 20 })
    const b = planLeadChange({ status: 'x' }, { status: 'pre-rnr' }, 'L-1', rules, at, { startHour: 9, endHour: 12, slotMinutes: 30 })
    expect(a.task?.id).toBe(b.task?.id)
  })
  // Design question, not marked as a bug: generated follow-ups may land on Sunday, while m13 treats Mon-Sat as working days.
  it('a Saturday-evening change rolls to Monday (Sunday is skipped, matching m13)', () => {
    const out = staggerDue(new Date('2026-12-26T13:00:00Z'), 'L-1') // Sat 18:30 IST
    expect(ist(out).date).toBe('2026-12-28')
  })
})
