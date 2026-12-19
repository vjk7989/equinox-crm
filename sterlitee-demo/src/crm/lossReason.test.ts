import { describe, expect, it } from 'vitest'
import { freshDefaultLists } from '../../functions/src/crm/listsLib'
import { asksLossReason, lossNote, lossPatch, validateLoss } from './lossReason'
import { DEFAULT_STATUSES } from './leadStatuses'

const lists = () => {
  const base = freshDefaultLists()
  base.custom['c-competitors'].items = [{ id: 'c-acme', label: 'Acme Homes', active: true }]
  return base
}
const lost = DEFAULT_STATUSES.find(status => status.id === 'sm-lost')!

describe('loss reason on final statuses', () => {
  it('asks only for flagged statuses while the admin list has reasons', () => {
    expect(asksLossReason(lost, lists())).toBe(true)
    expect(asksLossReason(DEFAULT_STATUSES.find(status => status.id === 'sm-sold'), lists())).toBe(false)
    const empty = lists()
    empty.custom['c-lossreasons'].items = []
    expect(asksLossReason(lost, empty)).toBe(false)
  })

  it('needs a reason from the list and an optional competitor from the list', () => {
    expect(validateLoss({ reason: '', competitor: '' }, lists())).toBe('Pick a loss reason')
    expect(validateLoss({ reason: 'c-nope', competitor: '' }, lists())).toBe('Pick a loss reason')
    expect(validateLoss({ reason: 'c-location', competitor: '' }, lists())).toBe('')
    expect(validateLoss({ reason: 'c-location', competitor: 'c-acme' }, lists())).toBe('')
    expect(validateLoss({ reason: 'c-location', competitor: 'c-x' }, lists())).toBe('Pick a competitor from the list')
  })

  it('writes the fields on loss and clears them when the lead leaves a loss status', () => {
    expect(lossPatch({ reason: 'c-location', competitor: '' }, false, 'T', 'sm-negotiation')).toEqual({ lossReason: 'c-location', lossCompetitor: '', lostAt: 'T', lossFrom: 'sm-negotiation' })
    expect(lossPatch(null, true, 'T')).toEqual({ lossReason: '', lossCompetitor: '', lostAt: '', lossFrom: '' })
    expect(lossPatch(null, false, 'T')).toEqual({})
  })

  it('puts the reason, competitor and note on the history line', () => {
    expect(lossNote(' went cold ', { reason: 'c-location', competitor: 'c-acme' }, lists())).toBe('Lost: Location, competitor: Acme Homes. went cold')
    expect(lossNote('', { reason: 'c-location', competitor: '' }, lists())).toBe('Lost: Location')
  })
})
