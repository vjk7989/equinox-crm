import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS } from '../../../src/auth/roles'
import { DEFAULT_BOOKING_ROLES, DEFAULT_PRICING_ROLES, mayIssueCostSheet } from './costSheetAccessLib'

describe('mayIssueCostSheet', () => {
  it('admin always may', () => {
    expect(mayIssueCostSheet('admin', { bookingRoles: [], pricingRoles: [] })).toBe(true)
  })
  it('follows the admin booking and pricing roles once permissions are saved', () => {
    expect(mayIssueCostSheet('sales-head', { bookingRoles: ['sales-head'] })).toBe(true)
    expect(mayIssueCostSheet('accounts', { pricingRoles: ['accounts'] })).toBe(true)
    expect(mayIssueCostSheet('executive', { bookingRoles: ['manager'], pricingRoles: [] })).toBe(false)
    expect(mayIssueCostSheet('manager', {})).toBe(true)
    expect(mayIssueCostSheet('executive', {})).toBe(false)
  })
  it('with no permissions saved the page defaults apply: manager only', () => {
    for (const permissions of [undefined, null, 'x', []]) {
      expect(mayIssueCostSheet('manager', permissions)).toBe(true)
      expect(mayIssueCostSheet('executive', permissions)).toBe(false)
      expect(mayIssueCostSheet('accounts', permissions)).toBe(false)
    }
  })
  it('defaults equal the page defaults in src/auth/roles.ts', () => {
    expect(DEFAULT_BOOKING_ROLES).toEqual(DEFAULT_PERMISSIONS.bookingRoles)
    expect(DEFAULT_PRICING_ROLES).toEqual(DEFAULT_PERMISSIONS.pricingRoles)
  })
})
