import { describe, expect, it } from 'vitest'
import { buildPlan } from '../m9-meta-attribution.mjs'

const meta = (id, data) => ({ id, data })
const metaLeads = [
  meta('LG-1', { status: 'created', leadId: 'L-MT-1', formId: 'F-1', adId: 'AD-1', adName: 'Spring ad', campaignName: 'Spring', platform: 'fb' }),
  meta('LG-2', { status: 'duplicate', leadId: 'L-9' }),
  meta('LG-3', { status: 'created', leadId: 'L-MT-3', formId: 'F-1' }),
  meta('LG-4', { status: 'created', leadId: 'L-MT-gone' }),
]

describe('m9 meta attribution backfill', () => {
  it('patches only created leads that have no attribution, omitting empty values', () => {
    const leads = [{ id: 'L-MT-1', data: {} }, { id: 'L-MT-3', data: { attribution: { channel: 'meta' } } }, { id: 'L-9', data: {} }]
    const { report, writes } = buildPlan({ metaLeads, leads })
    expect(report.updated).toEqual([{ leadId: 'L-MT-1', leadgenId: 'LG-1', attribution: { channel: 'meta', campaignName: 'Spring', adId: 'AD-1', adName: 'Spring ad', formId: 'F-1', platform: 'fb' } }])
    expect(report.skipped).toEqual({ noLead: 1, alreadyHas: 1 })
    expect(writes).toHaveLength(1)
    expect(writes[0].updateMask.fieldPaths).toEqual(['attribution', 'updatedAt', 'updatedBy'])
  })

  it('is idempotent once attribution is stored', () => {
    const leads = [{ id: 'L-MT-1', data: { attribution: { channel: 'meta' } } }, { id: 'L-MT-3', data: { attribution: { channel: 'meta' } } }]
    expect(buildPlan({ metaLeads, leads }).writes).toEqual([])
  })
})
