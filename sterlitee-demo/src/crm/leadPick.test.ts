import { describe, expect, it } from 'vitest'
import { ARCHIVED_ONLY_MESSAGE, leadOwnerOption, searchLeads } from './leadPick'

const live = [{ id: 'L1', name: 'Asha Rao', phone: '+91 98765 43210' }]
const archived = [{ id: 'L2', name: 'Tutorial Lead', phone: '9000000001' }]

describe('searchLeads', () => {
  it('finds live leads by name and by phone', () => {
    expect(searchLeads(live, archived, 'asha').matches.map(lead => lead.id)).toEqual(['L1'])
    expect(searchLeads(live, archived, '98765 43210').matches.map(lead => lead.id)).toEqual(['L1'])
  })
  it('flags a search that only archived leads match, and offers nothing to pick', () => {
    expect(searchLeads(live, archived, 'tutorial')).toEqual({ matches: [], onlyArchived: true })
    expect(searchLeads(live, archived, '9000000001').onlyArchived).toBe(true)
    expect(ARCHIVED_ONLY_MESSAGE).toBe('Only archived leads match. Restore the lead first.')
  })
  it('says nothing about archived when nothing matches at all, or a live lead matches', () => {
    expect(searchLeads(live, archived, 'zzz').onlyArchived).toBe(false)
    expect(searchLeads([...live, ...archived.map(lead => ({ ...lead, name: 'Asha Two' }))], archived, 'asha').onlyArchived).toBe(false)
    expect(searchLeads(live, archived, '  ').onlyArchived).toBe(false)
  })
})

describe('leadOwnerOption', () => {
  const options = ['Admin@Sterlitee.in', 'ravi@sterlitee.in']
  const labels = { 'Admin@Sterlitee.in': 'Admin', 'ravi@sterlitee.in': 'Ravi K' }
  it('matches the owner email without regard to case', () => expect(leadOwnerOption({ execEmail: 'RAVI@sterlitee.in' }, options, labels)).toBe('ravi@sterlitee.in'))
  it('falls back to the owner name when the lead has no email', () => expect(leadOwnerOption({ exec: 'ravi k' }, options, labels)).toBe('ravi@sterlitee.in'))
  it('returns nothing for an owner who is not staff, so the field is not guessed', () => expect(leadOwnerOption({ execEmail: 'x@y.in', exec: 'Nobody' }, options, labels)).toBeUndefined())
})
