import { describe, expect, it } from 'vitest'
import { canTransitionDesignChange, computeTargetAt, shouldEscalate, transitionDesignChange } from './serviceLib'

const statuses = [{ name: 'Open' }, { name: 'Closed', closed: true }]
describe('serviceLib SLA', () => {
  it('target = created + slaHours', () => {
    expect(computeTargetAt('2026-12-01T00:00:00.000Z', { slaHours: 48 })).toBe('2026-12-03T00:00:00.000Z')
  })
  it('rejects bad sla', () => {
    expect(() => computeTargetAt('2026-12-01T00:00:00.000Z', { slaHours: 0 })).toThrow()
    expect(() => computeTargetAt('nope', { slaHours: 4 })).toThrow()
  })
  it('escalates once after target', () => {
    const r = { targetAt: '2026-12-03T00:00:00.000Z', status: 'Open' }
    expect(shouldEscalate(r, statuses, new Date('2026-12-02T23:59:00.000Z'))).toBe(false)
    expect(shouldEscalate(r, statuses, new Date('2026-12-03T00:01:00.000Z'))).toBe(true)
    expect(shouldEscalate({ ...r, escalatedAt: '2026-12-03T00:02:00.000Z' }, statuses, new Date('2026-12-04T00:00:00.000Z'))).toBe(false)
  })
  it('not when closed', () => {
    expect(shouldEscalate({ targetAt: '2026-12-03T00:00:00.000Z', status: 'Closed' }, statuses, new Date('2027-01-01'))).toBe(false)
  })
})
describe('design change machine', () => {
  it('legal path', () => {
    expect(transitionDesignChange('requested', 'quoted')).toBe('quoted')
    expect(transitionDesignChange('quoted', 'buyer-approved')).toBe('buyer-approved')
    expect(transitionDesignChange('quoted', 'rejected')).toBe('rejected')
    expect(transitionDesignChange('buyer-approved', 'demanded')).toBe('demanded')
  })
  it('refuses illegal moves', () => {
    expect(() => transitionDesignChange('requested', 'demanded')).toThrow()
    expect(() => transitionDesignChange('rejected', 'quoted')).toThrow()
    expect(canTransitionDesignChange('demanded', 'requested')).toBe(false)
    expect(canTransitionDesignChange('bogus', 'quoted')).toBe(false)
    expect(canTransitionDesignChange('quoted', 'constructor')).toBe(false)
  })
})
