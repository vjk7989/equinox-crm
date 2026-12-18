import { describe, expect, it } from 'vitest'
import { ROLES, type Role } from '../auth/roles'
import { DEFAULT_STATUSES } from './leadStatuses'
import { assignChanges, auditDetail, bulkStatusOptions, canBulkAssign, confirmText, patchMany, selectedRows, toggleAll, toggleId } from './bulkActions'

describe('bulk lead actions (#44)', () => {
  it('toggles single ids without mutating the old set', () => {
    const first = new Set(['a'])
    expect([...toggleId(first, 'b')]).toEqual(['a', 'b'])
    expect([...toggleId(first, 'a')]).toEqual([])
    expect([...first]).toEqual(['a'])
  })

  it('select-all takes the shown rows and clears when they are all selected', () => {
    expect([...toggleAll(new Set(['a']), ['a', 'b'])]).toEqual(['a', 'b'])
    expect([...toggleAll(new Set(['a', 'b']), ['a', 'b'])]).toEqual([])
    expect([...toggleAll(new Set(), [])]).toEqual([])
  })

  it('only selected rows that are still shown are acted on', () => {
    expect(selectedRows([{ id: 'a' }, { id: 'b' }], new Set(['b', 'gone'])).map(row => row.id)).toEqual(['b'])
  })

  it('assigns exec and execEmail together to the chosen ids only', () => {
    const rows = patchMany([{ id: 'a', exec: 'X' }, { id: 'b', exec: 'Y' }], ['b'], assignChanges({ email: 'r@x.com', name: 'Ravi' }))
    expect(rows).toEqual([{ id: 'a', exec: 'X' }, { id: 'b', exec: 'Ravi', execEmail: 'r@x.com' }])
  })

  it('confirmation shows the count', () => {
    expect(confirmText('assign', 3, 'Ravi')).toBe('Assign 3 leads to Ravi?')
    expect(confirmText('status', 1, 'Callback')).toBe('Change the status of 1 lead to Callback?')
    expect(confirmText('export', 12, '')).toBe('Export 12 leads to a CSV file?')
  })

  it('audit entries carry counts only', () => {
    expect(auditDetail('assign', 4)).toEqual({ event: 'bulk_update', detail: 'assign 4' })
    expect(auditDetail('status', 2)).toEqual({ event: 'bulk_update', detail: 'status 2' })
    expect(auditDetail('export', 9)).toEqual({ event: 'export', detail: 'leads 9 rows' })
  })
})

describe('bulk decisions (#44)', () => {
  it('status options exclude deal-driven statuses', () => {
    const options = bulkStatusOptions(DEFAULT_STATUSES)
    expect(options.length).toBeGreaterThan(0)
    expect(options.some(status => status.dealDriven)).toBe(false)
    expect(DEFAULT_STATUSES.some(status => status.dealDriven)).toBe(true)
  })

  it('assign is offered to roles that see all leads and hidden from own-only roles', () => {
    const role = (id: string) => ROLES.find(item => item.id === id) as Role
    expect(canBulkAssign(role('admin'))).toBe(true)
    expect(canBulkAssign(role('manager'))).toBe(true)
    expect(canBulkAssign(role('executive'))).toBe(false)
    expect(canBulkAssign({ ...role('manager'), ownOnly: true })).toBe(false)
  })
})
