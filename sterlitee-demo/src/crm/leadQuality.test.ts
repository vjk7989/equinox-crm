import { describe, expect, it } from 'vitest'
import { dataIssueLeadIds, isJunkName, isTypoEmail, issuesByLead, leadQuality } from './leadQuality'
import { buildLeadViewContext, matchesLeadView, visibleLeadViews } from './leadViews'
import { DEFAULT_LEAD_VIEWS } from './crmSettings'

const rules = (leads: Record<string, unknown>[], id: string) => leadQuality(leads).filter(row => row.id === id).map(row => row.rule).sort()

describe('leadQuality rules', () => {
  it('finds same phone, same email and same name without phone', () => {
    const leads = [
      { id: 'a', name: 'Ravi Kumar', phone: '98765 43210', email: 'r@x.com' },
      { id: 'b', name: 'Other Person', phoneKey: '9876543210', email: 'R@x.com' },
      { id: 'c', name: 'Meena Rao', phone: '' },
      { id: 'd', name: 'meena  rao', phone: '9000000001' },
    ]
    expect(rules(leads, 'a')).toEqual(['same_email', 'same_phone'])
    expect(rules(leads, 'b')).toEqual(['same_email', 'same_phone'])
    expect(rules(leads, 'c')).toEqual(['no_phone', 'same_name_no_phone'])
    expect(rules(leads, 'd')).toEqual(['same_name_no_phone'])
  })
  it('flags typo emails and junk names but not real domains', () => {
    expect(isTypoEmail('a@gmial.com')).toBe(true)
    expect(isTypoEmail('a@gmail.con')).toBe(true)
    expect(isTypoEmail('a@yahoo.com')).toBe(false)
    expect(isTypoEmail('')).toBe(false)
    expect(isJunkName('12345')).toBe(true)
    expect(isJunkName('A')).toBe(true)
    expect(isJunkName('Ravi')).toBe(false)
    expect(isJunkName('')).toBe(false)
  })
  it('ignores archived leads', () => {
    expect(leadQuality([{ id: 'a', name: 'Ravi', phone: '' , archived: true }])).toEqual([])
    expect(leadQuality([{ id: 'a', name: 'Ravi', phone: '', archived: 1 }])).toEqual([])
  })
  it('groups rules per lead', () => {
    expect(issuesByLead([{ id: 'a', name: '123', phone: '' }]).get('a')).toEqual(['no_phone', 'junk_name'])
    expect([...dataIssueLeadIds([{ id: 'a', name: 'Ravi', phone: '9876543210' }])]).toEqual([])
  })
})

describe('Data issues view', () => {
  const base = { email: 'a@b.c', today: '2026-12-20', tasks: [], visits: [], doneVisitStatuses: [], isFinal: () => false }
  it('matches only leads with issues and only when the list was given', () => {
    const leads = [{ id: 'a', name: 'Ravi', phone: '' }, { id: 'b', name: 'Meena', phone: '9876543210' }]
    const ctx = buildLeadViewContext({ ...base, leads })
    expect(matchesLeadView('data-issues', leads[0], ctx)).toBe(true)
    expect(matchesLeadView('data-issues', leads[1], ctx)).toBe(false)
    expect(matchesLeadView('data-issues', leads[0], buildLeadViewContext(base))).toBe(false)
  })
  it('is shown to admins only', () => {
    expect(visibleLeadViews(DEFAULT_LEAD_VIEWS).some(view => view.id === 'data-issues')).toBe(false)
    expect(visibleLeadViews(DEFAULT_LEAD_VIEWS, true).some(view => view.id === 'data-issues')).toBe(true)
  })
})
