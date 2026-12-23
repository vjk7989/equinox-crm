import { beforeEach, describe, expect, it, vi } from 'vitest'

const fake = vi.hoisted(() => {
  type Data = Record<string, any>
  const docs = new Map<string, Data>()
  const state = { n: 0 }
  const snap = (path: string) => ({ exists: docs.has(path), id: path.split('/').pop(), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const ref = (path: string) => ({ path, id: path.split('/').pop(), get: async () => snap(path) })
  const db = {
    doc: ref,
    collection: (col: string) => ({ col, doc: () => ref(`${col}/auto${++state.n}`), where: (field: string, _op: string, value: unknown) => ({ query: { col, field, value } }) }),
    runTransaction: async (fn: (t: unknown) => Promise<unknown>) => {
      const ops: { kind: 'set' | 'update'; path: string; data: Data }[] = []
      const tx = {
        get: async (target: any) => {
          if (target.query || target.col) {
            const q = target.query ?? target
            const paths = [...docs.keys()].filter(p => p.startsWith(`${q.col}/`) && (!target.query || docs.get(p)![q.field] === q.value))
            return { docs: paths.map(p => snap(p)) }
          }
          return snap(target.path)
        },
        set: (r: { path: string }, data: Data) => ops.push({ kind: 'set', path: r.path, data }),
        update: (r: { path: string }, data: Data) => ops.push({ kind: 'update', path: r.path, data }),
      }
      const result = await fn(tx)
      for (const op of ops) {
        if (op.kind === 'update' && !docs.has(op.path)) throw new Error(`update on missing ${op.path}`)
        docs.set(op.path, { ...(op.kind === 'update' ? docs.get(op.path) : {}), ...structuredClone(op.data) })
      }
      return result
    },
  }
  return { docs, db, state }
})

vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => '__ts', delete: () => '__delete' } }))
vi.mock('firebase-functions/v2/https', async () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (a: unknown, b?: unknown) => b ?? a }
})

const { crmApprovalSubmit, crmApprovalDecide, submitServerApproval } = await import('./crmApprovals')
const { APPROVAL_TYPES, DEFAULT_APPROVALS } = await import('./crm/approvalsLib')
type Fn = (r: unknown) => Promise<any>
const as = (email: string, data: unknown) => ({ auth: { token: { email, email_verified: true } }, data })
const submit = (email: string, data: unknown) => (crmApprovalSubmit as unknown as Fn)(as(email, data))
const decide = (email: string, data: unknown) => (crmApprovalDecide as unknown as Fn)(as(email, data))
const row = (path: string) => fake.docs.get(path) as Record<string, any>

const serverSubmit = () => submitServerApproval(fake.db as never, { type: 'meta-budget', subjectId: 'C1', amount: 2500, requestedBy: 'exec@x.com', summary: 'Raise budget' })

beforeEach(() => {
  fake.docs.clear()
  fake.state.n = 0
  for (const [email, role] of [['exec@x.com', 'executive'], ['boss@x.com', 'admin']]) fake.docs.set(`allowlist/${email}`, { role })
  fake.docs.set('meta_changes/C1', { status: 'pending' })
})

describe('meta-budget approval', () => {
  it('is a registered type with an admin-only default chain', () => {
    expect(APPROVAL_TYPES).toContain('meta-budget')
    expect(DEFAULT_APPROVALS.chains['meta-budget']).toEqual([{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }])
  })

  it('the browser callable refuses it', async () => {
    await expect(submit('exec@x.com', { type: 'meta-budget', subjectId: 'C1', amount: 1 })).rejects.toMatchObject({ code: 'permission-denied' })
    expect([...fake.docs.keys()].some(p => p.startsWith('approvals/'))).toBe(false)
  })

  it('server helper creates a pending admin approval with the summary as note', async () => {
    const result = await serverSubmit()
    expect(result.status).toBe('pending')
    const doc = row(`approvals/${result.id}`)
    expect(doc).toMatchObject({ type: 'meta-budget', subjectId: 'C1', amount: 2500, requestedBy: 'exec@x.com', approverRoles: ['admin'] })
    expect(doc.log[0].note).toBe('Raise budget')
  })

  it('server helper fails when the change does not exist', async () => {
    fake.docs.delete('meta_changes/C1')
    await expect(serverSubmit()).rejects.toMatchObject({ code: 'not-found' })
  })

  it('approval marks meta_changes approved, no other side effects', async () => {
    const { id } = await serverSubmit()
    expect(await decide('boss@x.com', { id, decision: 'approve' })).toEqual({ id, status: 'approved' })
    expect(row('meta_changes/C1')).toMatchObject({ status: 'approved', approvedBy: 'boss@x.com', approvedAt: '__ts' })
  })

  it('rejection marks meta_changes rejected', async () => {
    const { id } = await serverSubmit()
    await decide('boss@x.com', { id, decision: 'reject' })
    expect(row('meta_changes/C1').status).toBe('rejected')
    expect(row(`approvals/${id}`).status).toBe('rejected')
  })

  it('reduce is refused and leaves everything pending', async () => {
    const { id } = await serverSubmit()
    await expect(decide('boss@x.com', { id, decision: 'reduce', amount: 100 })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(row(`approvals/${id}`).status).toBe('pending')
    expect(row('meta_changes/C1').status).toBe('pending')
  })

  it('existing types still submit through the callable', async () => {
    fake.docs.set('crm_units/U1', { status: 'Available', restriction: { typeId: 'legal' } })
    const result = await submit('exec@x.com', { type: 'restriction-lift', subjectId: 'U1', amount: 0 })
    expect(result.status).toBe('pending')
  })
})
