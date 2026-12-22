import { describe, expect, it } from 'vitest'
import { RECORDS_BACKFILLED } from '../../functions/src/partners/verifiedLib'
import { fromFields } from '../migrate/lib.mjs'
import { buildPlan, ID } from '../migrate/m23-partner-records.mjs'

describe('m23 partner records', () => {
  it('leaves the marker the server looks for', () => {
    expect(RECORDS_BACKFILLED).toBe(`migrations/${ID}`)
  })

  it('records only leads with a partner and no record, never over an existing one', () => {
    const { report, writes } = buildPlan({
      leads: [{ id: 'a', data: { partner: ' Asha Realty ' } }, { id: 'b', data: { partner: 'c-aaa111' } }, { id: 'c', data: { partner: '  ' } }, { id: 'd', data: {} }],
      records: [{ id: 'b' }],
      now: new Date('2026-12-22T00:00:00Z'),
    })
    expect(report).toEqual({ scanned: 4, withPartner: 2, alreadyRecorded: 1, toCreate: 1 })
    expect(writes.map(write => [write.update.name.split('/documents/')[1], fromFields(write.update.fields), write.currentDocument])).toEqual([
      ['lead_partners/a', { partner: 'Asha Realty', how: 'backfill', by: '', at: '2026-12-22T00:00:00.000Z' }, { exists: false }],
    ])
  })
})
