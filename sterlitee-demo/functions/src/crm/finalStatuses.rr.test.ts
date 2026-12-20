import { describe, expect, it } from 'vitest'
import defaults from '../../../src/crm/leadSettingsDefaults.json'
import { DEFAULT_STATUS_FINALS, isFinalLeadFor } from './finalStatuses'

describe('server final statuses', () => {
  it('the default table matches the client defaults', () => {
    expect(DEFAULT_STATUS_FINALS).toEqual(Object.fromEntries(defaults.statuses.map(status => [status.id, (status as { isFinal?: boolean }).isFinal === true])))
  })
  it('with no settings document the defaults apply, including legacy ids', () => {
    const isFinal = isFinalLeadFor(undefined)
    expect([isFinal({ status: 'sm-lost' }), isFinal({ status: 'Lost' }), isFinal({ status: 'Booked' }), isFinal({ status: 'pre-junk' }), isFinal({ status: 'pre-fresh' }), isFinal({ status: 'x' }), isFinal({})]).toEqual([true, true, true, true, false, false, false])
  })
  it('the admin statuses win', () => {
    const isFinal = isFinalLeadFor({ doc: { statuses: [{ id: 'a', isFinal: true }, { id: 'sm-lost', isFinal: false }] } })
    expect([isFinal({ status: 'a' }), isFinal({ status: 'sm-lost' })]).toEqual([true, false])
  })
})
