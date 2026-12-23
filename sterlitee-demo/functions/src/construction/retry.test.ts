import { describe, expect, it, vi } from 'vitest'

// A lost reply: the phone sends the same request id again.
const docs = vi.hoisted(() => new Map<string, any>())
const db = vi.hoisted(() => {
  const ref = (path: string) => ({ path, get: async () => ({ data: () => docs.get(path), exists: docs.has(path) }) })
  return {
    doc: ref,
    runTransaction: async (work: any) => work({
      get: async (at: { path: string }) => ({ data: () => docs.get(at.path), exists: docs.has(at.path) }),
      set: (at: { path: string }, value: any) => { docs.set(at.path, value) },
      update: (at: { path: string }, value: any) => { docs.set(at.path, { ...docs.get(at.path), ...value }) },
    }),
  }
})
vi.mock('./store', async load => ({
  ...await load<typeof import('./store')>(),
  caller: async () => ({ db, actor: { email: 'eng@x.com', isAdmin: false }, settings: (await import('./constructionLib')).sanitizeConSettings(undefined) }),
  siteOf: async () => ({ projectId: 'p', unitId: '' }),
  photosOf: async () => [],
  contractorOf: async () => '',
  today: () => '2026-12-22',
}))
const { conReportSave, conSnagSave, conInspectionSave } = await import('./records')
const call = (fn: any, data: object) => fn.run({ data })
const under = (prefix: string) => [...docs.keys()].filter(key => key.startsWith(prefix))

describe('the same request sent again', () => {
  it('never makes a second snag, report or inspection', async () => {
    const snag = { requestId: 'r1', projectId: 'p', title: 'Leak' }
    await call(conSnagSave, snag)
    expect(await call(conSnagSave, snag)).toEqual({ id: 'r1', rev: 1 })
    // Edited after the lost reply: the one record is brought up to date.
    expect(await call(conSnagSave, { ...snag, title: 'Leak at sink' })).toEqual({ id: 'r1', rev: 2 })
    expect(under('con_snags/')).toEqual(['con_snags/r1'])

    const report = { requestId: 'r2', projectId: 'p', date: '2026-12-22', rev: 0, work: 'Slab', labour: [] }
    await call(conReportSave, report)
    expect(await call(conReportSave, report)).toMatchObject({ rev: 1 })
    expect(await call(conReportSave, { ...report, work: 'Slab and walls' })).toMatchObject({ rev: 2 })
    await expect(call(conReportSave, { ...report, requestId: 'other' })).rejects.toMatchObject({ code: 'aborted' })

    const results = ['matches-the-drawing', 'level-and-plumb', 'no-cracks-or-damp', 'site-left-clean'].map(pointId => ({ pointId, result: 'pass' }))
    const inspection = { requestId: 'r3', projectId: 'p', checklistId: 'general', results }
    await call(conInspectionSave, inspection)
    expect(await call(conInspectionSave, inspection)).toEqual({ id: 'r3', snags: 0, changed: false })
    expect(await call(conInspectionSave, { ...inspection, results: results.map(row => ({ ...row, result: 'na' })) })).toMatchObject({ changed: true })
    expect(under('con_inspections/')).toEqual(['con_inspections/r3'])
  })
})
