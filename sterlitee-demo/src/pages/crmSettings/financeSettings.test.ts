import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_FINANCE, sanitizeFinance, type FinanceSettings } from '../../../functions/src/crm/financeSettingsLib'
import { FinanceSettingsSection } from './FinanceSettingsSection'
import { accessOf, draftErrors, draftOf, ledgerNameError, nextId, paiseToRupees, percentToBp, rupeesToPaise, settingsOf, type FinanceDraft } from './financeSettingsForm'

const base = (): FinanceDraft => draftOf(DEFAULT_FINANCE)
const withAccounts = (): FinanceSettings => ({
  ...DEFAULT_FINANCE,
  bankAccounts: [
    { id: 'acct-1', label: 'HDFC main', entityId: 'e1', last4: '1234', tracks: ['ats', 'atb'], archived: false },
    { id: 'acct-2', label: 'Old SBI', entityId: 'e1', last4: '9999', tracks: ['atb'], archived: true },
  ],
  bankFormats: [{ id: 'fmt-1', label: 'HDFC csv', skipRows: 3, dateCol: 0, dateFormat: 'DD/MM/YYYY', narrationCol: 1, refCol: null, debitCol: 4, creditCol: 5, balanceCol: null, archived: true }],
  tax: { ...DEFAULT_FINANCE.tax, rowTax: { booking: { mode: 'inclusive', rateBp: 1800 } } },
  refund: { kind: 'by-stage', value: 0, byStage: [{ stageKey: 'booked', chargeBp: 250 }], refundTds: true },
})

describe('bank account opening balance in the form', () => {
  const draftWith = (openingBalance: string, openingAsOf: string) => {
    const draft = draftOf(withAccounts())
    draft.accounts[0] = { ...draft.accounts[0], openingBalance, openingAsOf }
    return draft
  }
  it('types rupees, stores integer paise (negative allowed) and reads them back', () => {
    const saved = settingsOf(draftWith('-1,250.50', '2026-04-01'))
    expect(saved.bankAccounts[0]).toMatchObject({ openingBalancePaise: -125050, openingAsOf: '2026-04-01' })
    expect(saved.bankAccounts[1]).not.toHaveProperty('openingBalancePaise')
    expect(draftOf(saved).accounts[0]).toMatchObject({ openingBalance: '-1250.50', openingAsOf: '2026-04-01' })
    expect(draftErrors(draftWith('-1,250.50', '2026-04-01'))).toEqual([])
    expect(draftErrors(draftWith('', ''))).toEqual([])
  })
  it('needs both a valid amount and a real date', () => {
    expect(draftErrors(draftWith('abc', '2026-04-01')).join(' ')).toContain('opening balance in rupees')
    expect(draftErrors(draftWith('100', '')).join(' ')).toContain('as of')
    expect(draftErrors(draftWith('100', '2026-02-30')).join(' ')).toContain('as of')
    expect(draftErrors(draftWith('', '2026-04-01')).join(' ')).toContain('opening balance in rupees')
  })
})

describe('finance settings form', () => {
  it('round-trips the defaults unchanged', () => {
    expect(settingsOf(base())).toEqual(DEFAULT_FINANCE)
    expect(draftErrors(base())).toEqual([])
  })
  it('round-trips a filled-in setting through the server sanitizer', () => {
    const filled = withAccounts()
    expect(settingsOf(draftOf(filled))).toEqual(filled)
    expect(sanitizeFinance(settingsOf(draftOf(filled)))).toEqual(filled)
  })
  it('converts percent to basis points and rupees to paise exactly', () => {
    expect(percentToBp('18')).toBe(1800)
    expect(percentToBp('0.5')).toBe(50)
    expect(percentToBp('12.34')).toBe(1234)
    expect(percentToBp('1.15')).toBe(115)
    expect(rupeesToPaise('₹1,234.56'.replace('₹', ''))).toBe(123456)
    expect(rupeesToPaise('1,234.56')).toBe(123456)
    expect(rupeesToPaise('0.07')).toBe(7)
    expect(rupeesToPaise('30000')).toBe(3_000_000)
    expect(paiseToRupees(123456)).toBe('1234.56')
    expect(paiseToRupees(3_000_000)).toBe('30000')
  })
  it('stores typed values in the settings', () => {
    const draft = base()
    draft.trackAtb = { mode: 'exclusive', rate: '0.5' }
    draft.tds[0] = { ...draft.tds[0], single: '1,234.56' }
    const out = settingsOf(draft)
    expect(out.tax.trackDefault.atb.rateBp).toBe(50)
    expect(out.tax.tdsSections[0].singleLimitPaise).toBe(123456)
  })
  it('rejects a negative rate and a rate over 100%', () => {
    const draft = base()
    draft.chargeTax = { mode: 'exclusive', rate: '-5' }
    expect(draftErrors(draft).join('|')).toContain('cannot be negative')
    draft.chargeTax = { mode: 'exclusive', rate: '100.01' }
    expect(draftErrors(draft).join('|')).toContain('over 100%')
    draft.chargeTax = { mode: 'exclusive', rate: '100' }
    expect(draftErrors(draft)).toEqual([])
  })
  it('rejects a TDS threshold that is not a number', () => {
    const draft = base()
    draft.tds[1] = { ...draft.tds[1], annual: 'lots' }
    expect(draftErrors(draft).join('|')).toContain('TDS 194J yearly threshold: "lots" is not an amount')
    draft.tds[1] = { ...draft.tds[1], annual: '' }
    expect(draftErrors(draft).join('|')).toContain('enter an amount')
  })
  it('rejects a duplicate bank account', () => {
    const draft = draftOf(withAccounts())
    draft.accounts.push({ id: 'acct-3', label: 'Another', entityId: 'e1', last4: '1234', tracks: ['ats'], archived: false, openingBalance: '', openingAsOf: '' })
    expect(draftErrors(draft).join('|')).toContain('ending 1234 is listed twice')
    draft.accounts[2] = { ...draft.accounts[2], last4: '5555', label: 'hdfc MAIN' }
    expect(draftErrors(draft).join('|')).toContain('"hdfc main" is listed twice')
  })
  it('rejects a ledger name with formula characters', () => {
    expect(ledgerNameError('=SUM(A1)', 'x')).not.toBeNull()
    expect(ledgerNameError('@cmd', 'x')).not.toBeNull()
    expect(ledgerNameError('-1', 'x')).not.toBeNull()
    expect(ledgerNameError('Customer - {name}', 'x')).toBeNull()
    const draft = base()
    draft.ledger.gstOutput = '+Output'
    draft.ledger.expenseByHead = [{ key: 'travel', name: '=HYPERLINK("x")' }]
    const text = draftErrors(draft).join('|')
    expect(text).toContain('GST output ledger')
    expect(text).toContain('Expense ledger by head "travel"')
    draft.ledger.customerPattern = 'Customer'
    expect(draftErrors(draft).join('|')).toContain('include {name}')
  })
  it('checks bank format columns and refund and forecast inputs', () => {
    const draft = draftOf(withAccounts())
    draft.formats[0] = { ...draft.formats[0], debitCol: '', creditCol: '' }
    expect(draftErrors(draft).join('|')).toContain('debit column, a credit column, or both')
    const refund = base()
    refund.refund = { ...refund.refund, kind: 'percent', value: '101' }
    expect(draftErrors(refund).join('|')).toContain('over 100%')
    refund.refund = { ...refund.refund, kind: 'fixed', value: 'abc' }
    expect(draftErrors(refund).join('|')).toContain('not an amount')
    const cash = base()
    cash.horizon = '40'
    expect(draftErrors(cash).join('|')).toContain('1 to 36')
  })
  it('keeps archived accounts, formats and TDS sections', () => {
    const draft = draftOf(withAccounts())
    draft.tds[0] = { ...draft.tds[0], active: false }
    const out = settingsOf(draft)
    expect(out.bankAccounts.map(a => [a.id, a.archived])).toEqual([['acct-1', false], ['acct-2', true]])
    expect(out.bankFormats[0].archived).toBe(true)
    expect(out.tax.tdsSections[0].active).toBe(false)
    expect(sanitizeFinance(out).bankAccounts).toHaveLength(2)
  })
  it('keeps admin on every role and gives new rows unused ids', () => {
    const draft = base()
    draft.roles.recordBill = ['accounts']
    expect(draftErrors(draft).join('|')).toContain('admin must stay on "recordBill"')
    expect(nextId('acct', ['acct-1', 'acct-3'])).toBe('acct-4')
    expect(nextId('acct', ['acct-1', 'acct-2'])).toBe('acct-3')
  })
  it('keeps custom roles in the finance access list and admin on it', () => {
    const draft = draftOf(DEFAULT_FINANCE, ['accounts', 'site-engineer'])
    expect(accessOf(draft)).toEqual(['admin', 'accounts', 'site-engineer'])
    expect(draftErrors(draft)).toContain('Roles: admin must keep finance access')
    expect(draftErrors({ ...draft, access: accessOf(draft) })).toEqual([])
    expect(accessOf(base())).toEqual(['admin', 'accounts'])
  })
  it('offers every role but gre-desk for finance access', () => {
    const roles = [{ id: 'admin', label: 'Admin' }, { id: 'site-engineer', label: 'Site Engineer' }, { id: 'gre-desk', label: 'GRE Desk' }]
    const html = renderToStaticMarkup(createElement(FinanceSettingsSection, { settings: { finance: DEFAULT_FINANCE, entities: [], permissions: { financeRoles: ['admin'] } } as never, save: () => {}, notify: () => {}, roles }))
    const access = html.slice(html.indexOf('Can open finance'), html.indexOf('See finance pages'))
    expect(access).toContain('Site Engineer')
    expect(access).not.toContain('GRE Desk')
    const action = html.slice(html.indexOf('See finance pages'), html.indexOf('Record vendor bills'))
    expect(action).toContain('Site Engineer')
    expect(action).not.toContain('GRE Desk')
  })
  it('types the warning level as % and stores basis points', () => {
    const draft = base()
    expect(draft.budget.warn).toBe('80')
    draft.budget.warn = '92.5'
    expect(settingsOf(draft).budget.warnBp).toBe(9250)
    for (const bad of ['', 'abc', '-1', '0', '100.01']) {
      draft.budget.warn = bad
      expect(draftErrors(draft).join('|')).toContain('Budget warning')
    }
    draft.budget.warn = '100'
    expect(draftErrors(draft)).toEqual([])
  })
  it('renders the tabs', () => {
    const html = renderToStaticMarkup(createElement(FinanceSettingsSection, { settings: { finance: DEFAULT_FINANCE, entities: [], permissions: { financeRoles: ['admin', 'accounts'] } } as never, save: () => {}, notify: () => {}, roles: [{ id: 'admin', label: 'Admin' }] }))
    for (const label of ['Roles', 'Tax', 'Bank accounts', 'Bank formats', 'Ledger names', 'Budget', 'Refund', 'Cash &amp; profit']) expect(html).toContain(label)
    expect(html).toContain('Record vendor bills')
  })
})
