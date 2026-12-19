import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { fromFields, runMigration } from '../lib.mjs'
import { BY, ID, attributionOf, buildPlan } from '../m9-meta-attribution.mjs'

// W0.5 edge cases for the m9 backfill. main() is not exported, so the dry-run/apply flow is exercised through runMigration + buildPlan.
const meta = (id, data) => ({ id, data })
const lead = (id, data = {}) => ({ id, data })
const NOW = new Date('2026-12-19T00:00:00.000Z')
const decoded = write => fromFields(write.update.fields)

describe('attributionOf', () => {
  it('always sets channel meta and copies only the attribution keys', () => {
    expect(attributionOf({ status: 'created', leadId: 'L-1', leadgenId: 'LG-1', at: 'x', channel: 'google', formId: 'F-1' })).toEqual({ channel: 'meta', formId: 'F-1' })
  })
  it('drops whitespace-only and empty values and trims the rest', () => {
    expect(attributionOf({ campaignName: '   ', adName: '', adId: ' AD-1 ', platform: '\t' })).toEqual({ channel: 'meta', adId: 'AD-1' })
  })
  it('never yields undefined or non-string values (numeric ids, null)', () => {
    const attribution = attributionOf({ campaignId: 1202, adsetId: null, adId: undefined, formId: 'F-1' })
    expect(Object.values(attribution).every(value => typeof value === 'string')).toBe(true)
    expect(attribution).toEqual({ channel: 'meta', formId: 'F-1' })
  })
  it.each(['ig', 'fb'])('keeps platform %s', platform => expect(attributionOf({ platform }).platform).toBe(platform))
  it('keeps a very long campaign name intact', () => {
    const long = 'N'.repeat(5000)
    expect(attributionOf({ campaignName: long }).campaignName).toBe(long)
  })
  it('copies all eight fields when present', () => {
    const full = { campaignId: 'C', campaignName: 'CN', adsetId: 'AS', adsetName: 'ASN', adId: 'A', adName: 'AN', formId: 'F', platform: 'ig' }
    expect(attributionOf(full)).toEqual({ channel: 'meta', ...full })
  })
})

describe('buildPlan edges', () => {
  it('empty inputs produce no writes and zero counts', () => {
    expect(buildPlan({ metaLeads: [], leads: [] })).toEqual({ report: { updated: [], skipped: { noLead: 0, alreadyHas: 0 } }, writes: [] })
  })

  it.each(['duplicate', 'fetch_failed', 'paused', 'failed', undefined])('meta_leads status %s is ignored even when its lead exists', status => {
    const { report, writes } = buildPlan({ metaLeads: [meta('LG-1', { status, leadId: 'L-1', formId: 'F-1' })], leads: [lead('L-1')] })
    expect(writes).toEqual([])
    expect(report.skipped).toEqual({ noLead: 0, alreadyHas: 0 })
  })

  it.each([['missing', undefined], ['null', null], ['numeric', 123]])('a created doc with %s leadId writes nothing', (_label, leadId) => {
    const { writes } = buildPlan({ metaLeads: [meta('LG-1', { status: 'created', leadId, formId: 'F-1' })], leads: [lead('123')] })
    expect(writes).toEqual([])
  })

  it('a created doc whose lead was deleted counts as skipped.noLead', () => {
    const { report, writes } = buildPlan({ metaLeads: [meta('LG-1', { status: 'created', leadId: 'L-gone' }), meta('LG-2', { status: 'created', leadId: '' })], leads: [] })
    expect(writes).toEqual([])
    expect(report.skipped.noLead).toBe(2)
  })

  it('an already-attributed lead counts as skipped.alreadyHas and is not overwritten', () => {
    const { report, writes } = buildPlan({ metaLeads: [meta('LG-1', { status: 'created', leadId: 'L-1', campaignName: 'New' })], leads: [lead('L-1', { attribution: { channel: 'meta', campaignName: 'Old' } })] })
    expect(writes).toEqual([])
    expect(report.skipped.alreadyHas).toBe(1)
  })

  it('the write only touches attribution, updatedAt and updatedBy on the right document', () => {
    const { writes, report } = buildPlan({ metaLeads: [meta('LG-1', { status: 'created', leadId: 'L-1', campaignName: 'Spring', platform: 'ig' })], leads: [lead('L-1', { name: 'Asha', exec: 'Ravi' })] }, NOW)
    expect(writes).toHaveLength(1)
    expect(writes[0].update.name).toMatch(/\/documents\/crm_leads\/L-1$/)
    expect(writes[0].updateMask.fieldPaths).toEqual(['attribution', 'updatedAt', 'updatedBy'])
    expect(Object.keys(writes[0].update.fields).sort()).toEqual(['attribution', 'updatedAt', 'updatedBy'])
    expect(decoded(writes[0])).toEqual({ attribution: { channel: 'meta', campaignName: 'Spring', platform: 'ig' }, updatedAt: NOW.toISOString(), updatedBy: BY })
    expect(writes[0].update.fields.updatedAt).toEqual({ timestampValue: NOW.toISOString() })
    expect(report.updated).toEqual([{ leadId: 'L-1', leadgenId: 'LG-1', attribution: { channel: 'meta', campaignName: 'Spring', platform: 'ig' } }])
  })

  it('a second apply over the patched leads finds nothing to do', () => {
    const metaLeads = [meta('LG-1', { status: 'created', leadId: 'L-1', formId: 'F-1' }), meta('LG-2', { status: 'created', leadId: 'L-2', adId: 'AD' })]
    const leads = [lead('L-1'), lead('L-2')]
    const first = buildPlan({ metaLeads, leads }, NOW)
    expect(first.writes).toHaveLength(2)
    const after = leads.map(row => {
      const write = first.writes.find(w => w.update.name.endsWith(`/crm_leads/${row.id}`))
      return write ? lead(row.id, { ...row.data, ...decoded(write) }) : row
    })
    const second = buildPlan({ metaLeads, leads: after }, NOW)
    expect(second.writes).toEqual([])
    expect(second.report.skipped.alreadyHas).toBe(2)
  })

  it('a created doc with no attribution fields still writes channel meta', () => {
    const { writes } = buildPlan({ metaLeads: [meta('LG-1', { status: 'created', leadId: 'L-1' })], leads: [lead('L-1')] })
    expect(decoded(writes[0]).attribution).toEqual({ channel: 'meta' })
  })

  it('each lead is patched at most once even if two created docs point at it', () => {
    const { writes } = buildPlan({ metaLeads: [meta('LG-1', { status: 'created', leadId: 'L-1', adId: 'A' }), meta('LG-2', { status: 'created', leadId: 'L-1', adId: 'B' })], leads: [lead('L-1')] })
    expect(writes).toHaveLength(1)
  })
})

describe('m9 through runMigration', () => {
  const reportDir = new URL('../reports/', import.meta.url)
  afterAll(() => {
    if (!existsSync(reportDir)) return
    for (const f of readdirSync(reportDir)) if (f.startsWith('test-w05-')) rmSync(new URL(f, reportDir))
  })
  const data = { metaLeads: [meta('LG-1', { status: 'created', leadId: 'L-1', formId: 'F-1' }), meta('LG-4', { status: 'created', leadId: 'L-gone' })], leads: [lead('L-1')] }
  const mk = (marker = null) => ({ get: vi.fn(async () => marker), commit: vi.fn(async () => {}) })
  const plan = async () => buildPlan(data, NOW)

  it('exports the migration id', () => expect(ID).toBe('m9-meta-attribution'))

  it('dry run by default: no commit, a report with updated and skipped is written', async () => {
    const client = mk()
    const result = await runMigration('test-w05-dry', [], plan, { client })
    expect(result.applied).toBe(false)
    expect(client.commit).not.toHaveBeenCalled()
    const report = JSON.parse(readFileSync(result.file, 'utf8'))
    expect(report).toMatchObject({ mode: 'dry-run', writeCount: 1, skipped: { noLead: 1, alreadyHas: 0 } })
    expect(report.updated).toHaveLength(1)
  })

  it('--apply commits the attribution patches; a second --apply is a no-op', async () => {
    const run = () => 'gs://b/x/a'
    const first = mk()
    const applied = await runMigration('test-w05-apply', ['--apply', '--backup=gs://b/x'], plan, { client: first, run })
    expect(applied.applied).toBe(true)
    const [writes] = first.commit.mock.calls[0]
    expect(writes).toHaveLength(1)
    expect(writes[0].updateMask.fieldPaths).toEqual(['attribution', 'updatedAt', 'updatedBy'])
    const second = mk({ id: 'test-w05-apply' })
    expect((await runMigration('test-w05-apply', ['--apply', '--backup=gs://b/x'], plan, { client: second, run })).applied).toBe(false)
    expect(second.commit).not.toHaveBeenCalled()
  })

  it('--apply without a backup is refused before any commit', async () => {
    const client = mk()
    await expect(runMigration('test-w05-nb', ['--apply'], plan, { client })).rejects.toThrow(/backup/)
    expect(client.commit).not.toHaveBeenCalled()
  })
})
