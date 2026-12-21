import { describe, expect, it } from 'vitest'
import { DEFAULT_FINANCE, DEFAULT_TDS_SECTIONS, FINANCE_ROLE_KEYS, mayFinance, sanitizeFinance } from './financeSettingsLib'

describe('financeSettingsLib', () => {
  it('empty / garbage docs give the defaults', () => {
    expect(sanitizeFinance({})).toEqual(DEFAULT_FINANCE)
    expect(sanitizeFinance(undefined)).toEqual(DEFAULT_FINANCE)
    expect(sanitizeFinance('x')).toEqual(DEFAULT_FINANCE)
    expect(sanitizeFinance([1])).toEqual(DEFAULT_FINANCE)
  })
  it('defaults: five TDS sections, ATS exempt, ATB at construction rate', () => {
    expect(DEFAULT_TDS_SECTIONS.map((s) => s.id)).toEqual(['194C', '194J', '194H', '194I', '194Q'])
    expect(DEFAULT_FINANCE.tax.trackDefault.ats).toEqual({ mode: 'exempt', rateBp: 0 })
    expect(DEFAULT_FINANCE.tax.trackDefault.atb).toEqual({ mode: 'exclusive', rateBp: 500 })
    expect(Object.keys(DEFAULT_FINANCE.roles)).toEqual(FINANCE_ROLE_KEYS)
    expect(DEFAULT_FINANCE.ledgerMap.tdsPayable['194C']).toBeTruthy()
  })
  it('does not share state with the defaults', () => {
    const s = sanitizeFinance({})
    s.tax.tdsSections[0].active = false
    s.roles.viewFinance.push('hr')
    expect(DEFAULT_FINANCE.tax.tdsSections[0].active).toBe(true)
    expect(sanitizeFinance({}).roles.viewFinance).toEqual(['admin', 'accounts'])
  })
  it('keeps valid edits', () => {
    const s = sanitizeFinance({
      tax: { homeState: 'Telangana', trackDefault: { atb: { mode: 'inclusive', rateBp: 1200 } }, rowTax: { slab: { mode: 'exclusive', rateBp: 1800 } } },
      budget: { period: 'quarter', overBudget: 'block', notify: ['manager'] },
      cash: { horizonMonths: 12 },
      profit: { revenueBasis: 'receipts', costAlloc: 'saleValue' },
      refund: { kind: 'percent', value: 2500, refundTds: true, byStage: [{ stageKey: 'booked', chargeBp: 1000 }] },
    })
    expect(s.tax.homeState).toBe('Telangana')
    expect(s.tax.trackDefault.atb).toEqual({ mode: 'inclusive', rateBp: 1200 })
    expect(s.tax.trackDefault.ats.mode).toBe('exempt')
    expect(s.tax.rowTax.slab).toEqual({ mode: 'exclusive', rateBp: 1800 })
    expect(s.budget).toEqual({ period: 'quarter', overBudget: 'block', notify: ['manager'], warnBp: 8000 })
    expect(s.cash.horizonMonths).toBe(12)
    expect(s.profit).toEqual({ revenueBasis: 'receipts', costAlloc: 'saleValue' })
    expect(s.refund).toEqual({ kind: 'percent', value: 2500, refundTds: true, byStage: [{ stageKey: 'booked', chargeBp: 1000 }] })
  })
  it('bad values are dropped, not thrown', () => {
    const s = sanitizeFinance({
      tax: { trackDefault: { ats: { mode: 'weird', rateBp: 5 }, atb: { mode: 'exclusive', rateBp: -3 } }, rowTax: { a: { mode: 'x' }, b: 5 }, chargeTax: 7, homeState: 9 },
      budget: { period: 'decade', overBudget: 'panic' },
      cash: { horizonMonths: 0 },
      refund: { kind: 'percent', value: 99_999, byStage: [{ stageKey: 'a', chargeBp: 20_000 }, 'z'] },
      roles: { viewFinance: 'admin', recordBill: ['ghost', 'hr'] },
    })
    expect(s.tax.trackDefault.ats).toEqual(DEFAULT_FINANCE.tax.trackDefault.ats)
    expect(s.tax.trackDefault.atb).toEqual({ mode: 'exclusive', rateBp: 500 })
    expect(s.tax.rowTax).toEqual({})
    expect(s.tax.chargeTax).toEqual(DEFAULT_FINANCE.tax.chargeTax)
    expect(s.tax.homeState).toBe('')
    expect(s.budget.period).toBe('year')
    expect(s.budget.overBudget).toBe('flag')
    expect(s.cash.horizonMonths).toBe(6)
    expect(s.refund.value).toBe(0)
    expect(s.refund.byStage).toEqual([])
    expect(s.roles.viewFinance).toEqual(['admin', 'accounts'])
    expect(s.roles.recordBill).toEqual(['admin', 'ghost', 'hr'])
  })
  it('TDS sections: invalid rows dropped, duplicates dropped, archived (inactive) kept', () => {
    const good = { id: 'X1', label: 'Other', rateBp: { individual: 100, company: 200 }, singleLimitPaise: 5, annualLimitPaise: 9, active: false }
    const s = sanitizeFinance({ tax: { tdsSections: [good, good, { id: 'Y', label: 'no rate' }, { id: '', label: 'a', rateBp: { individual: 1, company: 1 } }, { ...good, id: 'X2', rateBp: { individual: 1.5, company: 1 } }, null] } })
    expect(s.tax.tdsSections).toEqual([good])
    expect(sanitizeFinance({ tax: { tdsSections: [] } }).tax.tdsSections).toEqual([])
  })
  it('bank accounts: bad rows dropped, archived kept, bad last4 blanked', () => {
    const s = sanitizeFinance({ bankAccounts: [
      { id: 'b1', label: 'HDFC', entityId: 'e1', last4: '1234', tracks: ['atb'] },
      { id: 'b2', label: 'Old', entityId: 'e1', last4: '12', archived: true },
      { id: 'b1', label: 'dup', entityId: 'e1' },
      { id: 'b3', label: 'no entity' },
    ] })
    expect(s.bankAccounts).toEqual([
      { id: 'b1', label: 'HDFC', entityId: 'e1', last4: '1234', tracks: ['atb'], archived: false },
      { id: 'b2', label: 'Old', entityId: 'e1', last4: '', tracks: ['ats', 'atb'], archived: true },
    ])
  })
  it('bank accounts: opening balance is integer paise (may be negative) with a real YYYY-MM-DD date, else dropped', () => {
    const acct = (over: Record<string, unknown>) => ({ id: 'b1', label: 'HDFC', entityId: 'e1', ...over })
    const open = (over: Record<string, unknown>) => sanitizeFinance({ bankAccounts: [acct(over)] }).bankAccounts[0]
    expect(open({ openingBalancePaise: -250050, openingAsOf: '2026-04-01' })).toMatchObject({ openingBalancePaise: -250050, openingAsOf: '2026-04-01' })
    expect(open({ openingBalancePaise: 0, openingAsOf: '2026-02-28' })).toMatchObject({ openingBalancePaise: 0 })
    for (const bad of [{ openingBalancePaise: 10.5, openingAsOf: '2026-04-01' }, { openingBalancePaise: '100', openingAsOf: '2026-04-01' }, { openingBalancePaise: 100, openingAsOf: '2026-02-30' }, { openingBalancePaise: 100, openingAsOf: '1/4/2026' }, { openingBalancePaise: 100 }, { openingAsOf: '2026-04-01' }]) {
      const a = open(bad)
      expect(a).not.toHaveProperty('openingBalancePaise')
      expect(a).not.toHaveProperty('openingAsOf')
    }
  })
  it('bank formats: need date, narration and an amount column', () => {
    const f = { id: 'f1', label: 'HDFC csv', skipRows: 3, dateCol: 0, dateFormat: 'DD/MM/YY', narrationCol: 1, refCol: 2, debitCol: 3, creditCol: 4, balanceCol: 5 }
    const s = sanitizeFinance({ bankFormats: [f, { ...f, id: 'f2', debitCol: undefined, creditCol: undefined }, { ...f, id: 'f3', dateCol: -1 }, { ...f, id: 'f4', creditCol: 'x', refCol: 'y', archived: true }] })
    expect(s.bankFormats.map((x) => x.id)).toEqual(['f1', 'f4'])
    expect(s.bankFormats[0]).toMatchObject({ dateFormat: 'DD/MM/YYYY', skipRows: 3, balanceCol: 5 })
    expect(s.bankFormats[1]).toMatchObject({ creditCol: null, refCol: null, archived: true })
  })
  it('ledger map: names kept, blanks fall back, section map editable', () => {
    const s = sanitizeFinance({ ledgerMap: { gstOutput: ' GST Out ', gstInput: '', bankByMode: { upi: 'HDFC Bank', neft: '' }, tdsPayable: { '194C': 'TDS 194C' }, expenseByHead: { rent: 'Rent A/c' } } })
    expect(s.ledgerMap.gstOutput).toBe('GST Out')
    expect(s.ledgerMap.gstInput).toBe('Input GST')
    expect(s.ledgerMap.bankByMode).toEqual({ upi: 'HDFC Bank' })
    expect(s.ledgerMap.tdsPayable).toEqual({ '194C': 'TDS 194C' })
    expect(s.ledgerMap.expenseByHead).toEqual({ rent: 'Rent A/c' })
  })
  it('is idempotent', () => {
    const once = sanitizeFinance({ tax: { homeState: 'Goa' }, bankAccounts: [{ id: 'a', label: 'b', entityId: 'e' }] })
    expect(sanitizeFinance(once)).toEqual(once)
  })
  it('mayFinance: admin always, others by list', () => {
    const s = sanitizeFinance({ roles: { recordBill: ['hr'], viewFinance: [] } })
    expect(mayFinance('admin', 'viewFinance', s)).toBe(true)
    expect(mayFinance('hr', 'recordBill', s)).toBe(true)
    expect(mayFinance('accounts', 'recordBill', s)).toBe(false)
    expect(mayFinance('accounts', 'export')).toBe(true)
    expect(mayFinance(undefined, 'export')).toBe(false)
    expect(mayFinance('executive', 'export')).toBe(false)
  })
  it('budget warnBp defaults to 8000 and is clamped to 1 to 10000', () => {
    const warn = (value: unknown) => sanitizeFinance({ budget: { warnBp: value } }).budget.warnBp
    expect(sanitizeFinance({}).budget.warnBp).toBe(8000)
    expect(warn(9000)).toBe(9000)
    expect(warn(0)).toBe(1)
    expect(warn(-5)).toBe(1)
    expect(warn(50_000)).toBe(10_000)
    expect(warn(8000.4)).toBe(8000)
    for (const bad of ['80', null, NaN, undefined, {}]) expect(warn(bad)).toBe(8000)
  })
})
