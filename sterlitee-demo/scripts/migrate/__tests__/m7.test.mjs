import { describe, expect, it } from 'vitest'
import { buildPlan, loadDefaults } from '../m7-phase2-settings.mjs'

const NOW = new Date('2026-12-19T00:00:00Z')
const live = statuses => ({ doc: { version: 1, groups: ['G'], statuses } })
const defaults = loadDefaults()

describe('m7 phase 2 status settings', () => {
  it('fills absent fields from the defaults and writes one masked patch by system:phase2', () => {
    const { report, writes } = buildPlan({ leadSettings: live([{ id: 'sm-lost', label: 'Lost' }, { id: 'sm-negotiation', label: 'Negotiation' }]) }, defaults, NOW)
    expect(report.seeded.find(item => item.id === 'sm-lost').add).toEqual({ needsLossReason: true, reactivatable: true })
    expect(report.seeded.find(item => item.id === 'sm-negotiation').add).toMatchObject({ probability: 70, bookInMonths: 0 })
    expect(writes).toHaveLength(1)
    expect(writes[0].updateMask.fieldPaths).toEqual(['doc', 'updatedAt', 'updatedBy'])
    expect(writes[0].update.fields.updatedBy.stringValue).toBe('system:phase2')
  })

  it('never overwrites a value the admin already has', () => {
    const { report } = buildPlan({ leadSettings: live([{ id: 'sm-negotiation', label: 'Negotiation', probability: 90 }]) }, defaults, NOW)
    expect(report.seeded.find(item => item.id === 'sm-negotiation').add).not.toHaveProperty('probability')
    expect(report.alreadySet).toBe(1)
  })

  it('reports default ids missing live and is idempotent once seeded', () => {
    const first = buildPlan({ leadSettings: live([{ id: 'sm-lost', label: 'Lost' }]) }, defaults, NOW)
    expect(first.report.missingLive).toContain('sm-negotiation')
    const seeded = live([{ id: 'sm-lost', label: 'Lost', needsLossReason: true, reactivatable: true }])
    const again = buildPlan({ leadSettings: seeded }, defaults, NOW)
    expect(again.writes).toEqual([])
  })

  it('does nothing when there is no saved lead_settings', () => {
    expect(buildPlan({ leadSettings: null }, defaults, NOW).writes).toEqual([])
  })
})
