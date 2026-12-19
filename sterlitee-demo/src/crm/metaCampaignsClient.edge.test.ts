import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sent: Record<string, unknown>[] = []
vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(() => (data: Record<string, unknown>) => { sent.push(data); return Promise.resolve({ data: { result: 'applied' } }) }),
}))
vi.mock('../firebase', () => ({ functions: {} }))

import { MetaConfirm, type MetaConfirmProps } from '../components/MetaConfirm'
import {
  budgetField, budgetText, changeBudget, changeSpendCap, changeStatus, flattenTree, healthIssues, isPreview, moneyText, outcomeOf, parseRupees, rupees, verdictKind, verdictText,
  type AccountHealth, type ChangeResult, type MetaNode,
} from './metaCampaignsClient'

const node = (id: string, extra: Partial<MetaNode> = {}): MetaNode => ({ id, name: id, status: 'ACTIVE', effectiveStatus: 'ACTIVE', dailyBudget: null, lifetimeBudget: null, spend: 0, leads: 0, cpl: null, ...extra })
const health = (extra: Partial<AccountHealth> = {}): AccountHealth => ({ accountStatus: 1, active: true, currency: 'INR', timezone: 'Asia/Kolkata', hasFunding: true, spendCap: null, amountSpent: 0, tosAccepted: true, disableReason: 0, ...extra })
const confirmProps = (extra: Partial<MetaConfirmProps> = {}): MetaConfirmProps => ({ title: 'Pause', what: 'Pause campaign', before: 'ACTIVE', after: 'PAUSED', moneyText: '', verdict: 'now', busy: false, onConfirm: () => {}, onCancel: () => {}, ...extra })
const confirmButton = (html: string) => html.match(/<button class="btn pri"[^>]*>[^<]*<\/button>/)?.[0] ?? ''
const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('parseRupees edges', () => {
  it('accepts commas, the rupee sign, padding and Indian grouping', () => {
    expect(parseRupees('1,500')).toBe(1500)
    expect(parseRupees('₹1500')).toBe(1500)
    expect(parseRupees(' 1500 ')).toBe(1500)
    expect(parseRupees('1,50,000')).toBe(150000)
  })
  it('rejects fractions, negatives, blank, junk and Devanagari digits', () => {
    for (const bad of ['1500.50', '-5', '', 'abc', '१५००', '₹', ',', '-0', 'Infinity', 'NaN', '1e400']) expect(parseRupees(bad), bad).toBeNull()
  })
  it('never returns NaN, a negative, zero or a non-integer', () => {
    const inputs = ['1,500', '₹1500', ' 1500 ', '1500.50', '1e3', '-5', '', 'abc', '१५००', '1,50,000', '-1,500', '₹-200', '0', '0.0', ' - 5', '+5', '1e-3', '9'.repeat(400)]
    for (const input of inputs) {
      const value = parseRupees(input)
      if (value !== null) expect(Number.isInteger(value) && value > 0, input).toBe(true)
    }
  })
  it('rejects scientific notation', () => {
    expect(parseRupees('1e3')).toBeNull()
  })
  it('rejects hex, binary and octal literals', () => {
    for (const bad of ['0x10', '0b11', '0o17']) expect(parseRupees(bad), bad).toBeNull()
  })
})

describe('rupees and budgetText edges', () => {
  it('formats edge numbers', () => {
    expect(rupees(null)).toBe('–')
    expect(rupees(undefined)).toBe('–')
    expect(rupees(Number.NaN)).toBe('–')
    expect(rupees(Number.POSITIVE_INFINITY)).toBe('–')
    expect(rupees(0)).toBe('₹0')
    expect(rupees(1e7)).toBe('₹1,00,00,000')
    expect(rupees(0.5)).toBe('₹1')
  })
  it('prefers the daily budget when both are present', () => {
    expect(budgetText(node('a', { dailyBudget: 1000, lifetimeBudget: 50000 }))).toBe('₹1,000/day')
    expect(budgetField(node('a', { dailyBudget: 1000, lifetimeBudget: 50000 }))).toEqual({ field: 'daily_budget', current: 1000 })
  })
  it('formats lifetime and zero budgets', () => {
    expect(budgetText(node('a', { lifetimeBudget: 0.5 }))).toBe('₹1 lifetime')
    expect(budgetText(node('a', { dailyBudget: 0 }))).toBe('₹0/day')
  })
  it('handles a budget sent as a string', () => {
    const stringBudget = node('a', { dailyBudget: '1000' as unknown as number })
    expect(budgetText(stringBudget)).not.toBe('–/day')
  })
  it('falls back to lifetime when the daily field is missing', () => {
    const missingDaily = node('a', { dailyBudget: undefined as unknown as null, lifetimeBudget: 5000 })
    expect(budgetText(missingDaily)).toBe('₹5,000 lifetime')
  })
})

describe('moneyText edges', () => {
  it('takes an object or a plain string', () => {
    expect(moneyText({ dailyDelta: 0, currency: 'INR', text: '' })).toBe('')
    expect(moneyText('')).toBe('')
    expect(moneyText({ dailyDelta: -200, currency: 'INR', text: '−₹200/day' })).toBe('−₹200/day')
  })
})

describe('flattenTree edges', () => {
  it('returns nothing for an empty tree', () => {
    expect(flattenTree([], new Set(['x']))).toEqual([])
  })
  it('handles missing adsets or ads under an expanded parent', () => {
    const rows = flattenTree([node('c1'), node('c2', { adsets: [node('s1')] })], new Set(['c1', 'c2', 's1']))
    expect(rows.map(row => [row.node.id, row.level, row.expandable, row.open])).toEqual([['c1', 'campaign', false, true], ['c2', 'campaign', true, true], ['s1', 'adset', false, true]])
  })
  it('keeps duplicate ids as separate rows; one expanded id opens every copy', () => {
    const rows = flattenTree([node('x', { adsets: [node('s')] }), node('x', { adsets: [node('s')] })], new Set(['x']))
    expect(rows.map(row => row.node.id)).toEqual(['x', 's', 'x', 's'])
  })
  it('stops at ads: deeper nesting is ignored', () => {
    const deep = node('a1', { ads: [node('too-deep')], adsets: [node('also-deep')] })
    const rows = flattenTree([node('c', { adsets: [node('s', { ads: [deep] })] })], new Set(['c', 's', 'a1']))
    expect(rows.map(row => `${row.level}:${row.node.id}:${row.depth}`)).toEqual(['campaign:c:0', 'adset:s:1', 'ad:a1:2'])
    expect(rows[2].expandable).toBe(false)
  })
  it('passes names through untouched and React escapes them', () => {
    const name = '<img src=x onerror=alert(1)>'
    const rows = flattenTree([node('c', { name })], new Set())
    expect(rows[0].node.name).toBe(name)
    const html = renderToStaticMarkup(createElement(MetaConfirm, confirmProps({ what: `Pause campaign "${name}"`, title: name })))
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
  it('no dangerouslySetInnerHTML in the Meta page or confirm dialog', () => {
    expect(source('../pages/MetaCampaigns.tsx')).not.toContain('dangerouslySetInnerHTML')
    expect(source('../components/MetaConfirm.tsx')).not.toContain('dangerouslySetInnerHTML')
  })
})

describe('verdict edges', () => {
  it('maps the known server verdicts', () => {
    expect(verdictText(verdictKind('ok'))).toBe('Applies now')
    expect(verdictText(verdictKind('approval'))).toBe('Goes to admin for approval')
    expect(verdictText(verdictKind('admin-only'))).toBe('Only an admin can do this')
  })
  // Spend cap previews carry no verdict (the server only lets admin set the cap), so undefined must stay 'now'.
  it('treats a missing verdict as applies now', () => {
    expect(verdictKind(undefined)).toBe('now')
  })
  it('admin-only disables Confirm; ok and approval do not', () => {
    expect(confirmButton(renderToStaticMarkup(createElement(MetaConfirm, confirmProps({ verdict: 'admin-only' }))))).toContain('disabled')
    expect(renderToStaticMarkup(createElement(MetaConfirm, confirmProps({ verdict: 'admin-only' })))).toContain('Only an admin can do this')
    expect(confirmButton(renderToStaticMarkup(createElement(MetaConfirm, confirmProps({ verdict: 'now' }))))).not.toContain('disabled')
    expect(confirmButton(renderToStaticMarkup(createElement(MetaConfirm, confirmProps({ verdict: 'approval' }))))).toContain('Send for approval')
  })
  it('busy disables Confirm and Cancel', () => {
    const html = renderToStaticMarkup(createElement(MetaConfirm, confirmProps({ busy: true })))
    expect(confirmButton(html)).toContain('disabled')
    expect(confirmButton(html)).toContain('Working…')
  })
  it('fails closed on an unknown verdict', () => {
    for (const unknown of ['weird', 'OK', 'APPROVAL', '', 'ok ', 1, null, {}]) expect(verdictKind(unknown), String(unknown)).toBe('admin-only')
  })
  it('an unknown verdict leaves Confirm disabled', () => {
    const html = renderToStaticMarkup(createElement(MetaConfirm, confirmProps({ verdict: verdictKind('needs-review') })))
    expect(confirmButton(html)).toContain('disabled')
  })
})

describe('healthIssues edges', () => {
  it('flags each problem alone', () => {
    expect(healthIssues(health({ active: false })).map(issue => issue.text)).toEqual(['The ad account is not active. Meta is not running your ads.'])
    expect(healthIssues(health({ hasFunding: false }))[0].text).toContain('Add a payment method in Ads Manager → Billing')
    expect(healthIssues(health({ tosAccepted: false }))).toHaveLength(1)
  })
  it('only false terms raise the terms issue, null does not', () => {
    expect(healthIssues(health({ tosAccepted: null, active: false }))).toHaveLength(1)
    expect(healthIssues(health({ tosAccepted: null })).some(issue => issue.text.includes('Lead Ads terms'))).toBe(false)
  })
})

describe('outcomeOf edges', () => {
  it('never reports success for an unknown or missing result', () => {
    for (const result of ['weird', 'APPLIED', 'success', '', 'applied ']) expect(outcomeOf({ result }).kind, result).toBe('failed')
    expect(outcomeOf({} as ChangeResult)).toEqual({ kind: 'failed', text: 'The change did not go through.' })
  })
  it('failed with no or empty message falls back to a default line', () => {
    expect(outcomeOf({ result: 'failed' })).toEqual({ kind: 'failed', text: 'The change did not go through.' })
    expect(outcomeOf({ result: 'failed', message: '' }).text).toBe('The change did not go through.')
  })
  it('maps every known result', () => {
    expect(outcomeOf({ result: 'applied' }).kind).toBe('applied')
    expect(outcomeOf({ result: 'stale' }).kind).toBe('stale')
    expect(outcomeOf({ result: 'aborted' }).kind).toBe('stale')
    expect(outcomeOf({ result: 'unchanged' }).kind).toBe('unchanged')
    expect(outcomeOf({ result: 'failed', message: 'x' })).toEqual({ kind: 'failed', text: 'x' })
    expect(outcomeOf({ result: 'pending-approval' })).toEqual({ kind: 'pending', text: 'Sent to admin for approval' })
  })
})

describe('isPreview edges', () => {
  it('treats needsConfirm: true as a preview even when a result is present', () => {
    expect(isPreview({ needsConfirm: true, money: 'x', result: 'applied' })).toBe(true)
  })
  it('requires needsConfirm to be exactly true', () => {
    for (const value of [undefined, 'true', 1, false, [], 'x']) expect(isPreview(value === undefined ? {} : { needsConfirm: value }), String(value)).toBe(false)
    expect(isPreview(undefined)).toBe(false)
    expect(isPreview('needsConfirm')).toBe(false)
  })
})

describe('change wrappers', () => {
  beforeEach(() => { sent.length = 0 })
  it('send confirm: true only when confirm is true', async () => {
    const status = { level: 'campaign', id: 'c1', status: 'PAUSED', expectedBefore: 'ACTIVE' } as const
    const budget = { level: 'adset', id: 's1', field: 'daily_budget', amount: 1500, expectedBefore: 1000 } as const
    await changeStatus(status, false)
    await changeStatus(status, true)
    await changeBudget(budget, false)
    await changeBudget(budget, true)
    await changeSpendCap(5000, false)
    await changeSpendCap(0, true)
    expect(sent.map(data => 'confirm' in data)).toEqual([false, true, false, true, false, true])
    expect(sent.filter(data => 'confirm' in data).every(data => data.confirm === true)).toBe(true)
    expect(sent[0]).toEqual({ action: 'setStatus', level: 'campaign', id: 'c1', status: 'PAUSED', expectedBefore: 'ACTIVE' })
    expect(sent[3]).toEqual({ action: 'setBudget', level: 'adset', id: 's1', field: 'daily_budget', amount: 1500, expectedBefore: 1000, confirm: true })
    expect(sent[5]).toEqual({ action: 'setSpendCap', amount: 0, confirm: true })
  })
  it('a confirm field in the change cannot sneak through on a preview call', async () => {
    await changeStatus({ level: 'ad', id: 'a', status: 'ACTIVE', expectedBefore: 'PAUSED', confirm: true } as never, false)
    expect('confirm' in sent[0]).toBe(false)
  })
  it('the page sends the status string and the current rupee amount as expectedBefore', () => {
    const page = source('../pages/MetaCampaigns.tsx')
    expect(page).toContain('expectedBefore: row.node.status')
    expect(page).toContain('expectedBefore: target.current')
    expect(budgetField(node('s', { dailyBudget: 1234 }))?.current).toBe(1234)
  })
})
