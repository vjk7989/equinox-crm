import { describe, expect, it } from 'vitest'
import { assignChanges, confirmText, patchMany, pinChanges } from './bulkActions'
import { DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'
import { pinChange, planScore, sanitizeScoring } from '../../functions/src/crm/scoringLib'
import { reassignment, reasonError } from '../../functions/src/crm/assignLib'

// Phase 2b: bulk reassign with a reason, bulk pin, and the settings defaults for scoring/escalation/assignment.
const NOW = new Date('2026-12-19T12:00:00.000Z')
const meera = { email: 'meera@x.com', name: 'Meera' }

describe('assignChanges', () => {
  it('carries a trimmed reason, and none at all when blank', () => {
    expect(assignChanges(meera, '  on leave  ')).toEqual({ exec: 'Meera', execEmail: 'meera@x.com', reassignReason: 'on leave' })
    expect(assignChanges(meera, '   ')).toEqual({ exec: 'Meera', execEmail: 'meera@x.com' })
    expect(assignChanges(meera)).toEqual({ exec: 'Meera', execEmail: 'meera@x.com' })
  })
  it('caps the reason at 300 characters', () => {
    expect(String(assignChanges(meera, 'x'.repeat(500)).reassignReason)).toHaveLength(300)
  })
  it('a blank reason is rejected when the admin requires one', () => {
    expect(reasonError(DEFAULT_CRM_SETTINGS.assignment, '  ')).not.toBe('')
  })
  it('applied by a signed-in editor, the trigger logs it with the reason', () => {
    const before = { id: 'L1', exec: 'Ravi', execEmail: 'ravi@x.com' }
    const [after] = patchMany([before], ['L1'], { ...assignChanges(meera, 'balance load'), updatedBy: 'boss@x.com' })
    expect(reassignment(before, after)).toEqual({ from: 'Ravi', to: 'Meera', by: 'boss@x.com', reason: 'balance load' })
  })
  it('only the selected rows change', () => {
    const rows = [{ id: 'A', exec: 'Ravi' }, { id: 'B', exec: 'Ravi' }]
    expect(patchMany(rows, ['B', 'missing'], assignChanges(meera)).map(row => row.exec)).toEqual(['Ravi', 'Meera'])
  })
})

describe('pinChanges', () => {
  it('pins a band and the score keeps the computed number', () => {
    const settings = sanitizeScoring({ rules: [{ field: 'source', value: 'Walk-in', points: 70 }], decayPerDay: 0 })
    expect(planScore({ source: 'Walk-in', ...pinChanges('cold') }, settings, { visitsDone: 0, callsConnected: 0 }, NOW)).toEqual({ score: 70, scoreBand: 'cold' })
  })
  it("'' releases the pin, logged as a removal", () => {
    expect(pinChanges('')).toEqual({ scoreBandPin: '' })
    expect(pinChange({ scoreBandPin: 'hot' }, { ...pinChanges(''), updatedBy: 'boss@x.com' })).toEqual({ from: 'hot', to: null, by: 'boss@x.com' })
  })
  it('the confirm text names the band and count', () => {
    expect(confirmText('pin', 1, 'Hot')).toBe('Pin the score band of 1 lead to Hot?')
    expect(confirmText('pin', 3, 'Cold')).toBe('Pin the score band of 3 leads to Cold?')
  })
})

describe('crm settings: scoring, escalation, assignment', () => {
  it('defaults when nothing is stored: 4h escalation to managers, reason required, scoring on', () => {
    const clean = sanitizeCrmSettings(undefined)
    expect(clean.escalation).toEqual({ enabled: true, afterHours: 4, fallbackRole: 'manager' })
    expect(clean.assignment.requireReason).toBe(true)
    expect(clean.scoring.enabled).toBe(true)
  })
  it('junk in each section falls back without touching the others', () => {
    const clean = sanitizeCrmSettings({ scoring: 'x', escalation: [], assignment: { weights: 5, requireReason: 'yes' } })
    expect(clean.scoring).toEqual(DEFAULT_CRM_SETTINGS.scoring)
    expect(clean.escalation).toEqual(DEFAULT_CRM_SETTINGS.escalation)
    expect(clean.assignment).toEqual(DEFAULT_CRM_SETTINGS.assignment)
  })
})
