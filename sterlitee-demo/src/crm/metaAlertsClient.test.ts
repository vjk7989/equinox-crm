import { describe, expect, it } from 'vitest'
import { actionLabel, campaignLabel, changeText, istTime, kindLabel, newestFirst, parseAlert, parseAudit, resultKind, resultLabel, rupees, sourceLabel, toIso, valueText } from './metaAlertsClient'

describe('metaAlertsClient', () => {
  it('parses an alert and defaults bad fields', () => {
    expect(parseAlert('a', { at: '2026-12-19T06:00:00.000Z', kind: 'spend-cap', campaignId: '', value: 3250, threshold: 3000, text: 'x', autoPaused: true })).toEqual({ id: 'a', at: '2026-12-19T06:00:00.000Z', kind: 'spend-cap', campaignId: '', campaignName: '', value: 3250, threshold: 3000, text: 'x', autoPaused: true })
    expect(parseAlert('b', { value: 'x', autoPaused: 'yes' })).toMatchObject({ value: 0, threshold: 0, text: '', autoPaused: false })
  })

  it('reads Firestore timestamps, ISO strings and rubbish', () => {
    expect(toIso({ toDate: () => new Date('2026-12-19T00:00:00Z') })).toBe('2026-12-19T00:00:00.000Z')
    expect(toIso({ seconds: 0 })).toBe('1970-01-01T00:00:00.000Z')
    expect(toIso('2026-01-01')).toBe('2026-01-01T00:00:00.000Z')
    expect(toIso(undefined)).toBe('')
    expect(toIso({ toDate: () => new Date('nope') })).toBe('')
  })

  it('formats money with Indian grouping', () => {
    expect(rupees(1234567)).toBe('₹12,34,567')
    expect(valueText(parseAlert('a', { value: 3250, threshold: 3000 }))).toBe('₹3,250 vs ₹3,000')
  })

  it('shows India time', () => {
    expect(istTime('2026-12-19T06:00:00Z')).toMatch(/19 Dec.*11:30/)
    expect(istTime('')).toBe('')
    expect(istTime('bad')).toBe('')
  })

  it('labels kinds, sources and results, passing unknown ones through', () => {
    expect(kindLabel('spend-cap')).toBe('Daily spend limit')
    expect(kindLabel('cpl-jump')).toBe('Cost per lead jump')
    expect(kindLabel('x')).toBe('x')
    expect(kindLabel('')).toBe('Alert')
    expect(kindLabel('constructor')).toBe('constructor')
    expect(sourceLabel('auto-pause')).toBe('Auto-pause')
    expect(sourceLabel('approval')).toBe('Approval')
    expect(sourceLabel('')).toBe('-')
    expect(resultKind('ok')).toBe('ok')
    expect(resultKind('error')).toBe('bad')
    expect(resultKind('stale')).toBe('warn')
    expect(resultLabel('pending-approval')).toBe('Awaiting approval')
  })

  it('describes a change before → after', () => {
    const budget = parseAudit('1', { action: 'budget:daily_budget', before: 1000, after: 1500, objectName: 'Spring', by: 'a@x.com', source: 'user', result: 'ok' })
    expect(changeText(budget)).toBe('Daily budget: ₹1,000 → ₹1,500')
    expect(budget.objectName).toBe('Spring')
    expect(changeText(parseAudit('2', { action: 'status:status', before: 'ACTIVE', after: 'PAUSED' }))).toBe('Status: ACTIVE → PAUSED')
    expect(changeText(parseAudit('3', { action: 'createForm' }))).toBe('createForm')
    expect(changeText(parseAudit('4', { action: 'budget:daily_budget', before: { a: 1 }, after: null }))).toBe('Daily budget: ... → -')
    expect(actionLabel('hasOwnProperty')).toBe('hasOwnProperty')
  })

  it('falls back to the object id when the name is empty', () => {
    expect(parseAudit('1', { objectId: '123' }).objectName).toBe('123')
  })

  it('sorts newest first without mutating', () => {
    const rows = [{ at: '2026-12-18' }, { at: '' }, { at: '2026-12-19' }]
    expect(newestFirst(rows).map(r => r.at)).toEqual(['2026-12-19', '2026-12-18', ''])
    expect(rows[0].at).toBe('2026-12-18')
  })

  it('keeps hostile alert text as plain data', () => {
    expect(parseAlert('a', { text: '<img src=x onerror=alert(1)>' }).text).toBe('<img src=x onerror=alert(1)>')
  })

  it('shows the campaign name, then the id, then the account', () => {
    expect(campaignLabel(parseAlert('a', { campaignId: '1', campaignName: ' Spring ' }))).toBe('Spring')
    expect(campaignLabel(parseAlert('a', { campaignId: '1', campaignName: '  ' }))).toBe('1')
    expect(campaignLabel(parseAlert('a', {}))).toBe('Whole account')
  })
})
