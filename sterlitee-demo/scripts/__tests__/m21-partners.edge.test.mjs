import { beforeEach, describe, expect, it, vi } from 'vitest'

const files = vi.hoisted(() => [])
vi.mock('node:fs', async original => {
  const real = await original()
  const quiet = { ...real, mkdirSync: () => undefined, writeFileSync: (_file, body) => void files.push(String(body)) }
  return { ...quiet, default: quiet }
})
const { ID, buildPlan } = await import('../migrate/m21-partners.mjs')
const { fromFields, runMigration } = await import('../migrate/lib.mjs')

const idOf = write => write.update.name.split('/documents/crm_partners/')[1]
const rows = plan => Object.fromEntries(plan.writes.map(write => [idOf(write), fromFields(write.update.fields)]))
const PAN = 'ABCDE1234F'
const messy = {
  list: [
    { id: 'c-aaa111', label: '  Acme  Homes ', active: true }, { id: 'c-aaa111', label: 'Repeat', active: true }, { id: 'c-bbb222', label: 'ACME homes', active: true },
    { id: 'c-ccc333', label: '', active: true }, { id: 'c-ddd444' }, { id: '', label: 'No id' }, { id: '   ', label: 'Blank id' }, { id: 7, label: 'Number id' }, null, undefined, {},
  ],
  profiles: [
    { id: 'c-aaa111', data: { name: null, pan: ` ${PAN.toLowerCase()} `, gstin: 12, state: undefined } }, { id: 'c-bbb222', data: { pan: PAN } },
    { id: 'Ravi & Söns, रवि', data: { name: '  ' } }, { id: 'empty', data: {} },
  ],
  entries: [
    { id: 'C-1', data: {} }, { id: 'C-2', data: { partnerId: '', partnerName: 'Nobody' } }, { id: 'C-3', data: { partnerId: null } }, { id: 'C-4', data: { partnerId: 42 } },
    { id: 'C-5', data: { partnerId: 'late', partnerName: '' } }, { id: 'C-6', data: { partnerId: 'late', partnerName: 'Late Name' } },
    ...['a/b', '.', '..', '__x__'].map((partnerId, n) => ({ id: `C-1${n}`, data: { partnerId } })),
  ],
}

describe('m21: messy data', () => {
  it('creates one usable partner per id and counts the unusable', () => {
    const plan = buildPlan(messy)
    expect(Object.keys(rows(plan)).sort()).toEqual(['c-aaa111', 'c-bbb222', 'c-ccc333', 'c-ddd444', 'empty', 'late', 'Ravi & Söns, रवि'].sort())
    expect(plan.report).toMatchObject({ unusableId: 4, created: 7, sharedPan: 1, withPan: 2 })
    expect(plan.writes).toHaveLength(plan.report.created)
  })
  it('every partner has a name, text tax fields, version 1 and active status', () => {
    for (const row of Object.values(rows(buildPlan(messy)))) {
      expect(row).toMatchObject({ kind: 'cp', status: 'active', version: 1, kyc: [], agreements: [] })
      expect(row.name.trim()).not.toBe('')
      for (const field of ['pan', 'gstin', 'state', 'reraExpiry']) expect(typeof row[field]).toBe('string')
    }
    expect(rows(buildPlan(messy)).late.name).toBe('Late Name')
  })
  it('nothing at all gives an empty plan', () => {
    expect(buildPlan({}).writes).toEqual([])
    expect(buildPlan({ list: [], profiles: [], entries: [], existing: [] }).report.created).toBe(0)
  })
  it('a second run creates only what is new', () => {
    const existing = Object.keys(rows(buildPlan(messy))).map(id => ({ id }))
    const plan = buildPlan({ ...messy, list: [...messy.list, { id: 'c-new999', label: 'New', active: true }], existing })
    expect(Object.keys(rows(plan))).toEqual(['c-new999'])
    expect(plan.report.alreadyRegistered).toBe(7)
  })
  it('every write is create-only', () => {
    expect(buildPlan(messy).writes.every(write => write.currentDocument?.exists === false)).toBe(true)
  })
})

describe('m21: running it', () => {
  let commits, marker
  const client = { get: async () => marker, commit: async writes => { commits.push(writes); if (writes.some(write => write.update.name.includes('/migrations/'))) marker = { id: ID } } }
  const plan = async () => buildPlan(messy)
  const apply = extra => runMigration(ID, ['--apply', '--backup=gs://bucket/backup', ...(extra ?? [])], plan, { client, run: () => 'gs://bucket/backup/' })
  beforeEach(() => { commits = []; marker = null; files.length = 0 })

  it('is a dry run by default and writes nothing', async () => {
    const result = await runMigration(ID, [], plan, { client })
    expect(result).toMatchObject({ applied: false, report: { mode: 'dry-run', writeCount: 7 } })
    expect(commits).toEqual([])
  })
  it('refuses to apply without a backup', async () => {
    await expect(runMigration(ID, ['--apply'], plan, { client })).rejects.toThrow('--backup')
    expect(commits).toEqual([])
  })
  it('applies once; the second apply is skipped', async () => {
    expect((await apply()).applied).toBe(true)
    expect(commits[0]).toHaveLength(7)
    const before = commits.length
    expect((await apply()).applied).toBe(false)
    expect(commits).toHaveLength(before)
  })
  it('the report file and result hold counts only, no names, ids or PANs', async () => {
    const result = await runMigration(ID, [], plan, { client })
    for (const text of [...files, JSON.stringify(result.report)]) for (const personal of [PAN, 'Acme', 'ACME', 'Ravi', 'Late Name', 'c-aaa111']) expect(text).not.toContain(personal)
    const { id, mode, ...counts } = result.report
    expect(Object.values(counts).every(Number.isInteger)).toBe(true)
  })
})
