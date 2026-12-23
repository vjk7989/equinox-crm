import { describe, expect, it, vi } from 'vitest'
import { docs, firestoreMock, reset } from '../partners/occFirestore.testutil'

vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})
vi.mock('../options', () => ({}))
const { conScheduleSave } = await import('./site')

const save = (projectId: string, name: string, rev: number) => (conScheduleSave as unknown as (request: object) => Promise<{ rev: number }>)({
  auth: { token: { email: 'adm@x.com', email_verified: true } },
  data: { projectId, unitId: 'V1', rev, activities: [{ id: 'a', name, plannedStart: '2026-12-01', plannedEnd: '2026-12-05', actualStart: '', actualEnd: '', progress: 0, dependsOn: [], contractorId: '', cancelled: false }] },
})
// A history already full, so that the next change pushes one entry out.
const fill = (tag: string) => docs.set('con_schedules/u-V1', { ...docs.get('con_schedules/u-V1')!, history: Array.from({ length: 500 }, (_, n) => ({ at: '', by: '', field: `${tag}${n}`, from: null, to: null })) })
const kept = (rows: { field: string }[], tag: string) => rows.filter(row => row.field.startsWith(tag)).map(row => row.field)

describe('a villa moved to another project', () => {
  it('keeps the history of the old plan and of the new one whole', async () => {
    reset()
    docs.set('allowlist/adm@x.com', { role: 'admin' })
    docs.set('crm_units/V1', { unitNo: 'V1', project: 'Sterlitee Regal Park' })
    await save('Sterlitee Regal Park', 'one', 0)
    fill('old')
    await save('Sterlitee Regal Park', 'two', 1)
    docs.set('crm_units/V1', { unitNo: 'V1', project: 'Sterlitee Heights' })
    await expect(save('Sterlitee Heights', 'b1', 2)).rejects.toThrow(/moved to another project/)
    const { rev } = await save('Sterlitee Heights', 'b1', 0)
    expect(rev).toBe(3)
    fill('new')
    await expect(save('Sterlitee Heights', 'b2', 1)).rejects.toMatchObject({ code: 'aborted' })
    await save('Sterlitee Heights', 'b2', rev)
    const aside = [...docs].filter(([path]) => path.startsWith('con_schedules/u-V1/history/')).flatMap(([, row]) => (row as { changes: { field: string }[] }).changes)
    const old = [...aside, ...(docs.get('con_old_plans/u-V1-2') as { history: { field: string }[] }).history]
    const now = [...aside, ...(docs.get('con_schedules/u-V1') as { history: { field: string }[] }).history]
    expect(new Set(kept(old, 'old')).size).toBe(500)
    expect(new Set(kept(now, 'new')).size).toBe(500)
  })
})
