import { describe, expect, it } from 'vitest'
import { buildPlan, ID } from '../m18-finance-tags.mjs'
import { runMigration } from '../lib.mjs'

const booking = (id, unitId) => ({ id, data: unitId === undefined ? {} : { unitId } })
const row = (id, data) => ({ id, data })
const bookings = [booking('B1', 'U1'), booking('B2', 'U2'), booking('B3')]
const names = write => write.update.name.split('/documents/')[1]

describe('m18 buildPlan', () => {
  it('stamps only the missing unitId, from the booking', () => {
    const { writes, report } = buildPlan({ bookings, records: {
      crm_receipts: [row('R1', { bookingId: 'B1' }), row('R2', { bookingId: 'B2', unitId: 'KEEP' })],
      crm_demands: [row('D1', { bookingId: 'B2' })],
      crm_documents: [row('X1', { bookingId: 'B1' })],
    } })
    expect(writes.map(names)).toEqual(['crm_receipts/R1', 'crm_demands/D1', 'crm_documents/X1'])
    expect(writes[0].update.fields).toEqual({ unitId: { stringValue: 'U1' } })
    expect(writes[0].updateMask).toEqual({ fieldPaths: ['unitId'] })
    expect(report.byCollection.crm_receipts).toEqual({ scanned: 2, alreadyTagged: 1, stamped: 1, unmatched: 0 })
  })
  it('reports unmatched records instead of guessing', () => {
    const { writes, report } = buildPlan({ bookings, records: { crm_receipts: [row('R1', { bookingId: 'B3' }), row('R2', { bookingId: 'GONE' }), row('R3', {})] } })
    expect(writes).toHaveLength(0)
    expect(report.unmatched).toEqual([
      { collection: 'crm_receipts', id: 'R1', bookingId: 'B3', reason: 'booking has no unit' },
      { collection: 'crm_receipts', id: 'R2', bookingId: 'GONE', reason: 'booking not found' },
      { collection: 'crm_receipts', id: 'R3', bookingId: '', reason: 'no booking' },
    ])
  })
  it('a second run over tagged records is a no-op', () => {
    const records = { crm_receipts: [row('R1', { bookingId: 'B1' })] }
    const first = buildPlan({ bookings, records })
    expect(first.writes).toHaveLength(1)
    const second = buildPlan({ bookings, records: { crm_receipts: [row('R1', { bookingId: 'B1', unitId: 'U1' })] } })
    expect(second.writes).toHaveLength(0)
    expect(second.report.byCollection.crm_receipts.alreadyTagged).toBe(1)
  })
  it('an empty database plans nothing', () => {
    expect(buildPlan({ bookings: [], records: {} }).writes).toEqual([])
  })
})

describe('m18 run', () => {
  const client = () => ({ list: async () => [], get: async () => null, commit: async () => { throw new Error('must not write') } })
  it('apply needs a backup', async () => {
    await expect(runMigration(ID, ['--apply'], async () => ({ report: {}, writes: [] }), { client: client() })).rejects.toThrow('--backup')
  })
})
