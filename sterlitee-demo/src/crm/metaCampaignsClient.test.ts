import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ functions: {} }))

import { duplicateOutcome, isSafePreviewSrc, budgetField, budgetText, flattenTree, healthIssues, isPreview, moneyText, outcomeOf, parseRupees, rupees, verdictKind, verdictText, type AccountHealth, type MetaNode } from './metaCampaignsClient'

const node = (id: string, extra: Partial<MetaNode> = {}): MetaNode => ({ id, name: id, status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: null, lifetimeBudget: null, spend: 0, leads: 0, cpl: null, ...extra })
const health = (extra: Partial<AccountHealth> = {}): AccountHealth => ({ accountStatus: 1, active: true, currency: 'INR', timezone: 'Asia/Kolkata', hasFunding: true, spendCap: null, amountSpent: 0, tosAccepted: true, disableReason: 0, ...extra })

describe('verdicts', () => {
  it('maps the server verdict to a kind and a line', () => {
    expect(verdictText(verdictKind('ok'))).toBe('Applies now')
    expect(verdictText(verdictKind('approval'))).toBe('Goes to admin for approval')
    expect(verdictText(verdictKind('admin-only'))).toBe('Only an admin can do this')
    expect(verdictKind(undefined)).toBe('now')
  })
})

describe('budget display', () => {
  it('shows daily, marks lifetime, and dashes when none', () => {
    expect(budgetText(node('a', { dailyBudget: 1000 }))).toBe('₹1,000/day')
    expect(budgetText(node('a', { lifetimeBudget: 250000 }))).toBe('₹2,50,000 lifetime')
    expect(budgetText(node('a'))).toBe('–')
  })
  it('only rows with a budget can edit one', () => {
    expect(budgetField(node('a', { dailyBudget: 500 }))).toEqual({ field: 'daily_budget', current: 500 })
    expect(budgetField(node('a', { lifetimeBudget: 900 }))).toEqual({ field: 'lifetime_budget', current: 900 })
    expect(budgetField(node('a'))).toBeNull()
  })
  it('rupees and money text', () => {
    expect(rupees(null)).toBe('–')
    expect(rupees(12.6)).toBe('₹13')
    expect(moneyText('Set the cap to ₹5,000')).toBe('Set the cap to ₹5,000')
    expect(moneyText({ dailyDelta: 500, currency: 'INR', text: '+₹500/day' })).toBe('+₹500/day')
    expect(moneyText(undefined)).toBe('')
  })
})

describe('flattenTree', () => {
  const campaigns = [node('c1', { adsets: [node('s1', { ads: [node('a1'), node('a2')] }), node('s2', { ads: [] })] }), node('c2')]
  it('hides children until the parent is expanded', () => {
    expect(flattenTree(campaigns, new Set()).map(row => row.node.id)).toEqual(['c1', 'c2'])
    expect(flattenTree(campaigns, new Set(['c1'])).map(row => row.node.id)).toEqual(['c1', 's1', 's2', 'c2'])
    expect(flattenTree(campaigns, new Set(['c1', 's1'])).map(row => `${row.level}:${row.node.id}:${row.depth}`)).toEqual(['campaign:c1:0', 'adset:s1:1', 'ad:a1:2', 'ad:a2:2', 'adset:s2:1', 'campaign:c2:0'])
  })
  it('marks which rows can expand', () => {
    const rows = flattenTree(campaigns, new Set(['c1']))
    expect(rows.map(row => [row.node.id, row.expandable, row.open])).toEqual([['c1', true, true], ['s1', true, false], ['s2', false, false], ['c2', false, false]])
  })
})

describe('healthIssues', () => {
  it('has none for a healthy account or before it loads', () => {
    expect(healthIssues(health())).toEqual([])
    expect(healthIssues(null)).toEqual([])
    expect(healthIssues(health({ tosAccepted: null }))).toEqual([])
  })
  it('flags inactive, unfunded and unaccepted terms, each with a link', () => {
    const issues = healthIssues(health({ active: false, hasFunding: false, tosAccepted: false }))
    expect(issues).toHaveLength(3)
    expect(issues.every(issue => issue.href.startsWith('https://'))).toBe(true)
    expect(issues.map(issue => issue.text).join(' ')).toContain('Add a payment method in Ads Manager → Billing')
    expect(issues.map(issue => issue.text).join(' ')).toContain('Accept the Lead Ads terms for your Page')
  })
})

describe('results', () => {
  it('maps every outcome', () => {
    expect(outcomeOf({ result: 'applied' }).kind).toBe('applied')
    expect(outcomeOf({ result: 'pending-approval', approvalId: 'x' }).kind).toBe('pending')
    expect(outcomeOf({ result: 'stale' })).toEqual({ kind: 'stale', text: 'Changed on Meta since you loaded it. Refreshed.' })
    expect(outcomeOf({ result: 'aborted', message: 'm' }).kind).toBe('stale')
    expect(outcomeOf({ result: 'unchanged' }).kind).toBe('unchanged')
    expect(outcomeOf({ result: 'failed', message: 'Meta said no' })).toEqual({ kind: 'failed', text: 'Meta said no' })
    expect(outcomeOf({ result: 'weird' }).kind).toBe('failed')
  })
  it('detects a confirm preview', () => {
    expect(isPreview({ needsConfirm: true, money: 'x' })).toBe(true)
    expect(isPreview({ result: 'applied' })).toBe(false)
    expect(isPreview(null)).toBe(false)
  })
})

describe('parseRupees', () => {
  it('accepts whole positive amounts with commas or the rupee sign', () => {
    expect(parseRupees('1,500')).toBe(1500)
    expect(parseRupees(' ₹2000 ')).toBe(2000)
  })
  it('rejects blank, zero, negative, fractions and junk', () => {
    for (const bad of ['', '  ', '0', '-5', '10.5', 'abc', '1e3x']) expect(parseRupees(bad)).toBeNull()
  })
})

describe('isSafePreviewSrc', () => {
  it('accepts https on facebook.com, fb.com and their subdomains', () => {
    for (const ok of ['https://www.facebook.com/ads/api/preview_iframe.php?d=1', 'https://facebook.com/x', 'https://business.fb.com/p', 'https://fb.com/p']) expect(isSafePreviewSrc(ok), ok).toBe(true)
  })
  it('rejects everything else', () => {
    for (const bad of ['http://www.facebook.com/x', 'https://evil.com/?u=facebook.com', 'https://facebook.com.evil.com/x', 'https://notfacebook.com/x', 'https://user:pw@facebook.com/x', 'https://facebook.com:8443/x', 'javascript:alert(1)', '//facebook.com/x', 'facebook.com', '', null, undefined, 5])
      expect(isSafePreviewSrc(bad), String(bad)).toBe(false)
  })
})

describe('duplicateOutcome', () => {
  it('says the copy is paused, or that the id is missing', () => {
    expect(duplicateOutcome({ campaignId: '123' })).toContain('paused')
    expect(duplicateOutcome({})).toContain('did not return')
  })
  it('shows a server warning instead of the success text', () => {
    const text = duplicateOutcome({ campaignId: '1', warning: 'The copy may still be active. Check Ads Manager.' })
    expect(text).toBe('Warning: The copy may still be active. Check Ads Manager.')
    expect(text).not.toContain('paused')
    expect(duplicateOutcome({ campaignId: '1', warning: '  ' })).toContain('paused')
  })
})
