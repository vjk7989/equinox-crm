import { describe, expect, it } from 'vitest'
import { buildPlan, lostAtFor } from '../m12-loss-backfill.mjs'

const settings = () => ({ doc: { statuses: [
  { id: 'sm-lost', needsLossReason: true }, { id: 'pre-not-interested', needsLossReason: true }, { id: 'pre-false-enquiry', isFinal: true }, { id: 'pre-rnr' },
] } })
const lead = (id, status, extra = {}) => ({ id, data: { status, ...extra } })
const act = (leadId, to, at) => ({ id: `${leadId}-${at}`, data: { lead_id: leadId, kind: 'status', at, meta: { to } } })

describe('m12 lostAtFor', () => {
  it('takes the last status change into the current status', () => {
    const acts = [act('L1', 'sm-lost', '2026-01-01T00:00:00.000Z'), act('L1', 'sm-lost', '2026-02-01T00:00:00.000Z'), act('L1', 'pre-rnr', '2026-03-01T00:00:00.000Z')]
    expect(lostAtFor(lead('L1', 'sm-lost'), acts)).toEqual({ at: '2026-02-01T00:00:00.000Z', from: 'activity' })
  })
  it('falls back to migratedAt, then created, then null', () => {
    expect(lostAtFor(lead('L1', 'sm-lost', { migratedAt: '2026-05-01T00:00:00.000Z', created: '2026-04-01T00:00:00.000Z' }), [])).toMatchObject({ from: 'migratedAt' })
    expect(lostAtFor(lead('L1', 'sm-lost', { created: '2026-04-01T00:00:00.000Z' }), [])).toMatchObject({ from: 'created' })
    expect(lostAtFor(lead('L1', 'sm-lost', { created: 'junk' }), [])).toBeNull()
  })
})

describe('m12 buildPlan', () => {
  const leads = () => [lead('L1', 'sm-lost', { migratedAt: '2026-05-01T00:00:00.000Z' }), lead('L2', 'pre-false-enquiry', { created: '2026-04-01T00:00:00.000Z' }), lead('L3', 'sm-lost', { lostAt: '2026-01-01T00:00:00.000Z', lossReason: 'r-x' }), lead('L4', 'pre-rnr', { created: '2026-04-01T00:00:00.000Z' })]
  it('touches only loss-status leads without lostAt, never reason or status', () => {
    const { report, writes } = buildPlan({ leads: leads(), activities: [], leadSettings: settings() })
    expect(report.backfilled).toEqual(['L1', 'L2'])
    expect(report.skipped.alreadyHasLostAt).toBe(1)
    const fields = writes.filter(w => w.update.name.includes('crm_leads')).flatMap(w => w.updateMask.fieldPaths)
    expect(fields.every(f => ['lostAt', 'lossFrom', 'updatedBy'].includes(f))).toBe(true)
    // 2 leads + lead_settings flag for False enquiry
    expect(writes).toHaveLength(3)
    expect(report.falseEnquiryNeedsReason).toBe(true)
  })
  it('does not overwrite lossFrom and is idempotent', () => {
    const s = settings(); s.doc.statuses[2].needsLossReason = true
    const { writes } = buildPlan({ leads: [lead('L1', 'sm-lost', { created: '2026-04-01T00:00:00.000Z', lossFrom: 'nego' })], activities: [], leadSettings: s })
    expect(writes[0].updateMask.fieldPaths).toEqual(['lostAt', 'updatedBy'])
    const done = buildPlan({ leads: [lead('L1', 'sm-lost', { lostAt: '2026-04-01T00:00:00.000Z' })], activities: [], leadSettings: s })
    expect(done.writes).toHaveLength(0)
  })
})
