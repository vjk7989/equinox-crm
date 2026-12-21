import { describe, expect, it } from 'vitest'
import { CONSTRUCTION_GST_BP, DEFAULT_FINANCE, DEFAULT_TDS_SECTIONS, FINANCE_ROLE_KEYS, mayFinance, sanitizeFinance, type FinanceRoleKey } from './financeSettingsLib'

const tdsRow = (over: Record<string, unknown> = {}) => ({ id: '194X', label: 'Test', rateBp: { individual: 100, company: 200 }, singleLimitPaise: 0, annualLimitPaise: 0, ...over })
const bank = (over: Record<string, unknown> = {}) => ({ id: 'b1', label: 'HDFC', entityId: 'e1', last4: '1234', tracks: ['ats'], ...over })
const fmt = (over: Record<string, unknown> = {}) => ({ id: 'f1', label: 'HDFC CSV', dateCol: 0, narrationCol: 1, debitCol: 2, creditCol: 3, ...over })

describe('financeSettingsLib edge: never throws, falls back to defaults', () => {
  const hostile: unknown[] = [null, undefined, 0, NaN, '', 'finance', true, [], [1, 2], () => 1, new Date(0), Symbol('x')]
  it.each(hostile.map((v) => [String(typeof v === 'symbol' ? 'symbol' : v), v]))('top-level %s gives the defaults', (_l, v) => {
    expect(sanitizeFinance(v)).toEqual(DEFAULT_FINANCE)
  })
  it('arrays where objects are expected give the defaults section by section', () => {
    const s = sanitizeFinance({ roles: [], tax: [], budget: ['quarter'], cash: [12], profit: [], refund: [], ledgerMap: [] })
    expect(s).toEqual(DEFAULT_FINANCE)
  })
  it('objects where arrays are expected give empty or default lists', () => {
    const s = sanitizeFinance({ bankAccounts: { b1: bank() }, bankFormats: { f1: fmt() }, tax: { tdsSections: { a: tdsRow() } } })
    expect(s.bankAccounts).toEqual([])
    expect(s.bankFormats).toEqual([])
    expect(s.tax.tdsSections).toEqual(DEFAULT_TDS_SECTIONS)
  })
  it('every section given garbage still does not throw', () => {
    const junk = { a: 1, toString: 5 }
    expect(() => sanitizeFinance({ roles: junk, tax: { trackDefault: junk, rowTax: junk, chargeTax: 'x', tdsSections: [null, 1, 'x', []] }, bankAccounts: [null, 'x', 7], bankFormats: [null, []], ledgerMap: { bankByMode: [], tdsPayable: 'x' }, budget: junk, refund: { byStage: 'x' }, cash: junk, profit: junk })).not.toThrow()
  })
})

describe('financeSettingsLib edge: tax defaults and rates', () => {
  it('defaults: ATS exempt, ATB exclusive at the construction rate (500 bp), TDS 194C/J/H/I/Q', () => {
    const s = sanitizeFinance({})
    expect(s.tax.trackDefault.ats).toEqual({ mode: 'exempt', rateBp: 0 })
    expect(s.tax.trackDefault.atb).toEqual({ mode: 'exclusive', rateBp: 500 })
    expect(CONSTRUCTION_GST_BP).toBe(500)
    expect(s.tax.tdsSections.map((t) => t.id)).toEqual(['194C', '194J', '194H', '194I', '194Q'])
  })
  const badRates: unknown[] = [NaN, Infinity, -Infinity, -1, 10_001, 1e12, 18.5, '1800', null, true, {}]
  it.each(badRates.map((v) => [String(v), v]))('ATB rate %s falls back to 500 bp', (_l, v) => {
    expect(sanitizeFinance({ tax: { trackDefault: { atb: { mode: 'exclusive', rateBp: v } } } }).tax.trackDefault.atb).toEqual({ mode: 'exclusive', rateBp: 500 })
  })
  it('rate boundaries: 0 and 10000 kept, -1 and 10001 dropped', () => {
    const r = (rateBp: number) => sanitizeFinance({ tax: { chargeTax: { mode: 'inclusive', rateBp } } }).tax.chargeTax
    expect(r(0)).toEqual({ mode: 'inclusive', rateBp: 0 })
    expect(r(10_000)).toEqual({ mode: 'inclusive', rateBp: 10_000 })
    expect(r(-1)).toEqual({ mode: 'inclusive', rateBp: 1800 })
    expect(r(10_001)).toEqual({ mode: 'inclusive', rateBp: 1800 })
  })
  it('an unknown mode keeps the whole default rule; exempt forces rate 0', () => {
    expect(sanitizeFinance({ tax: { trackDefault: { ats: { mode: 'EXCLUSIVE', rateBp: 1200 } } } }).tax.trackDefault.ats).toEqual({ mode: 'exempt', rateBp: 0 })
    expect(sanitizeFinance({ tax: { trackDefault: { atb: { mode: 'exempt', rateBp: 1200 } } } }).tax.trackDefault.atb).toEqual({ mode: 'exempt', rateBp: 0 })
  })
  it('ATS switched from exempt to exclusive without a valid rate gets 0, not a made-up rate', () => {
    expect(sanitizeFinance({ tax: { trackDefault: { ats: { mode: 'exclusive', rateBp: 'x' } } } }).tax.trackDefault.ats).toEqual({ mode: 'exclusive', rateBp: 0 })
  })
  it('rowTax drops rows with a bad mode or an over-long key, trims keys', () => {
    const s = sanitizeFinance({ tax: { rowTax: { ' r1 ': { mode: 'exclusive', rateBp: 1200 }, r2: { mode: 'bogus' }, r3: 'exempt', ['k'.repeat(61)]: { mode: 'exempt' } } } })
    expect(s.tax.rowTax).toEqual({ r1: { mode: 'exclusive', rateBp: 1200 } })
  })
  it('homeState: blank or over-long falls back to the empty default', () => {
    expect(sanitizeFinance({ tax: { homeState: '   ' } }).tax.homeState).toBe('')
    expect(sanitizeFinance({ tax: { homeState: 'x'.repeat(121) } }).tax.homeState).toBe('')
    expect(sanitizeFinance({ tax: { homeState: ' Telangana ' } }).tax.homeState).toBe('Telangana')
  })
})

describe('financeSettingsLib edge: TDS sections', () => {
  it('bad bp, string numbers, missing id/label drop the row; limits default to 0', () => {
    const s = sanitizeFinance({ tax: { tdsSections: [
      tdsRow({ id: 'A', rateBp: { individual: NaN, company: 200 } }),
      tdsRow({ id: 'B', rateBp: { individual: '100', company: 200 } }),
      tdsRow({ id: 'C', rateBp: { individual: 100, company: 10_001 } }),
      tdsRow({ id: '', label: 'x' }),
      tdsRow({ id: 'D', label: '' }),
      tdsRow({ id: 'E', singleLimitPaise: -1, annualLimitPaise: Infinity }),
      tdsRow({ id: 'F', rateBp: [100, 200] }),
    ] } })
    expect(s.tax.tdsSections.map((t) => t.id)).toEqual(['E'])
    expect(s.tax.tdsSections[0]).toMatchObject({ singleLimitPaise: 0, annualLimitPaise: 0, active: true })
  })
  it('duplicate ids keep the first (after trimming); inactive rows are kept', () => {
    const s = sanitizeFinance({ tax: { tdsSections: [tdsRow({ id: '194C', label: 'first' }), tdsRow({ id: ' 194C ', label: 'second' }), tdsRow({ id: '194J', active: false })] } })
    expect(s.tax.tdsSections.map((t) => [t.id, t.label, t.active])).toEqual([['194C', 'first', true], ['194J', 'Test', false]])
  })
  it('an explicit empty list stays empty (admin removed all sections)', () => {
    expect(sanitizeFinance({ tax: { tdsSections: [] } }).tax.tdsSections).toEqual([])
  })
})

describe('financeSettingsLib edge: roles', () => {
  it('admin removed from a role list is put back', () => {
    const s = sanitizeFinance({ roles: { recordBill: ['accounts'], viewFinance: [] } })
    expect(s.roles.recordBill).toEqual(['admin', 'accounts'])
    expect(s.roles.viewFinance).toEqual(['admin'])
  })
  it('non-strings and duplicates are dropped, custom role ids survive', () => {
    expect(sanitizeFinance({ roles: { export: ['hr', 'hr', 'root', 7, null, 'admin', 'ADMIN'] } }).roles.export).toEqual(['hr', 'root', 'admin', 'ADMIN'])
    expect(sanitizeFinance({ roles: { export: ['site-engineer', 'Site_Lead2'] } }).roles.export).toEqual(['admin', 'site-engineer', 'Site_Lead2'])
  })
  it('prototype keys, the kiosk role and malformed ids are dropped, admin is forced in', () => {
    const out = sanitizeFinance({ roles: { export: ['__proto__', 'constructor', 'prototype', 'gre-desk', '', ' ', 'a b', 'x'.repeat(61), 'ok'] } }).roles.export
    expect(out).toEqual(['admin', 'ok'])
    expect(sanitizeFinance({ roles: { export: ['gre-desk'] } }).roles.export).toEqual(['admin'])
  })
  it('a role list given as a string falls back to the default', () => {
    expect(sanitizeFinance({ roles: { loans: 'hr' } }).roles.loans).toEqual(['admin', 'accounts'])
  })
  it('budget.notify does not force admin back in', () => {
    expect(sanitizeFinance({ budget: { notify: ['accounts'] } }).budget.notify).toEqual(['accounts'])
    expect(sanitizeFinance({ budget: { notify: [] } }).budget.notify).toEqual([])
  })
  it('every role key is always present', () => {
    expect(Object.keys(sanitizeFinance({ roles: { bogus: ['hr'] } }).roles).sort()).toEqual([...FINANCE_ROLE_KEYS].sort())
  })
})

describe('financeSettingsLib edge: prototype pollution', () => {
  it('a JSON "__proto__" key under roles grants nothing and pollutes nothing', () => {
    const raw = JSON.parse('{"roles":{"__proto__":{"viewFinance":["hr"]}}}')
    const s = sanitizeFinance(raw)
    expect(s.roles.viewFinance).toEqual(['admin', 'accounts'])
    expect(({} as Record<string, unknown>).viewFinance).toBeUndefined()
  })
  it('a "__proto__" rowTax key does not change the rowTax object prototype', () => {
    const s = sanitizeFinance(JSON.parse('{"tax":{"rowTax":{"__proto__":{"mode":"exclusive","rateBp":1200}}}}'))
    expect(Object.getPrototypeOf(s.tax.rowTax)).toBe(Object.prototype)
    expect((s.tax.rowTax as Record<string, unknown>).mode).toBeUndefined()
    expect(({} as Record<string, unknown>).mode).toBeUndefined()
  })
  it('a "__proto__" ledger name-map key does not change the map prototype', () => {
    const s = sanitizeFinance(JSON.parse('{"ledgerMap":{"expenseByHead":{"__proto__":"Hacked"}}}'))
    expect(Object.getPrototypeOf(s.ledgerMap.expenseByHead)).toBe(Object.prototype)
  })
  it('the result does not share references with DEFAULT_FINANCE', () => {
    const s = sanitizeFinance({})
    s.roles.viewFinance.push('hr')
    s.tax.tdsSections[0].rateBp.company = 1
    s.ledgerMap.tdsPayable['194C'] = 'x'
    s.budget.notify.push('hr')
    s.tax.trackDefault.atb.rateBp = 1
    expect(DEFAULT_FINANCE.roles.viewFinance).toEqual(['admin', 'accounts'])
    expect(DEFAULT_TDS_SECTIONS[0].rateBp.company).toBe(200)
    expect(DEFAULT_FINANCE.ledgerMap.tdsPayable['194C']).toBe('TDS Payable 194C')
    expect(DEFAULT_FINANCE.budget.notify).toEqual(['admin', 'accounts'])
    expect(DEFAULT_FINANCE.tax.trackDefault.atb.rateBp).toBe(500)
  })
})

describe('financeSettingsLib edge: bank accounts and formats', () => {
  it('archived accounts are kept; duplicates keep the first; bad last4 blanked; no tracks means both', () => {
    const s = sanitizeFinance({ bankAccounts: [bank({ archived: true }), bank({ label: 'dup' }), bank({ id: 'b2', last4: '12345', tracks: ['xyz'] }), bank({ id: 'b3', last4: 1234 }), bank({ id: 'b4', entityId: '' })] })
    expect(s.bankAccounts.map((b) => [b.id, b.label, b.archived, b.last4, b.tracks])).toEqual([
      ['b1', 'HDFC', true, '1234', ['ats']],
      ['b2', 'HDFC', false, '', ['ats', 'atb']],
      ['b3', 'HDFC', false, '', ['ats']],
    ])
  })
  it('formats: column boundaries 0 and 99 kept, 100 and -1 dropped; no amount column drops the row; archived kept', () => {
    const s = sanitizeFinance({ bankFormats: [
      fmt({ id: 'a', dateCol: 99, archived: true }),
      fmt({ id: 'b', dateCol: 100 }),
      fmt({ id: 'c', narrationCol: -1 }),
      fmt({ id: 'd', debitCol: null, creditCol: 'x' }),
      fmt({ id: 'e', debitCol: null, creditCol: 0, dateFormat: 'D/M/Y', skipRows: 101, refCol: 1.5 }),
    ] })
    expect(s.bankFormats.map((f) => f.id)).toEqual(['a', 'e'])
    expect(s.bankFormats[0].archived).toBe(true)
    expect(s.bankFormats[1]).toMatchObject({ debitCol: null, creditCol: 0, dateFormat: 'DD/MM/YYYY', skipRows: 0, refCol: null })
  })
})

describe('financeSettingsLib edge: budget, refund, cash, profit', () => {
  it('cash horizon: 1 and 36 kept, 0 and 37 fall back to 6', () => {
    const h = (n: unknown) => sanitizeFinance({ cash: { horizonMonths: n } }).cash.horizonMonths
    expect([h(1), h(36), h(0), h(37), h('12'), h(NaN)]).toEqual([1, 36, 6, 6, 6, 6])
  })
  it('budget period / overBudget unknown values fall back', () => {
    expect(sanitizeFinance({ budget: { period: 'week', overBudget: 'BLOCK' } }).budget).toMatchObject({ period: 'year', overBudget: 'flag' })
  })
  it('refund percent above 10000 bp falls back to 0; fixed allows big paise; byStage dedupes by stage', () => {
    expect(sanitizeFinance({ refund: { kind: 'percent', value: 10_001 } }).refund.value).toBe(0)
    expect(sanitizeFinance({ refund: { kind: 'percent', value: 10_000 } }).refund.value).toBe(10_000)
    expect(sanitizeFinance({ refund: { kind: 'fixed', value: 5_000_000_00 } }).refund.value).toBe(5_000_000_00)
    const r = sanitizeFinance({ refund: { byStage: [{ stageKey: 'token', chargeBp: 10_000 }, { stageKey: 'token', chargeBp: 1 }, { stageKey: 'x', chargeBp: -1 }, { stageKey: 'y', chargeBp: 10_001 }] } }).refund
    expect(r.byStage).toEqual([{ stageKey: 'token', chargeBp: 10_000 }])
    expect(r.refundTds).toBe(false)
  })
  it('refundTds is only true for literal true', () => {
    expect(sanitizeFinance({ refund: { refundTds: 'true' } }).refund.refundTds).toBe(false)
  })
})

describe('financeSettingsLib edge: mayFinance', () => {
  it('admin is always allowed, even for an unknown key or a settings doc that drops admin', () => {
    const s = { ...DEFAULT_FINANCE, roles: { ...DEFAULT_FINANCE.roles, recordBill: [] } }
    expect(mayFinance('admin', 'recordBill', s)).toBe(true)
    expect(mayFinance('admin', 'nope' as FinanceRoleKey)).toBe(true)
  })
  it('unknown role, undefined, empty string and case variants are refused', () => {
    expect(mayFinance('root', 'viewFinance')).toBe(false)
    expect(mayFinance(undefined, 'viewFinance')).toBe(false)
    expect(mayFinance('', 'viewFinance')).toBe(false)
    expect(mayFinance('Accounts', 'viewFinance')).toBe(false)
    expect(mayFinance('accounts', 'viewFinance')).toBe(true)
  })
  it('an unknown key refuses non-admins', () => {
    expect(mayFinance('accounts', 'payroll' as FinanceRoleKey)).toBe(false)
  })
  it.each(['constructor', 'toString', 'hasOwnProperty', '__proto__'])('an inherited key name (%s) refuses non-admins without throwing', (k) => {
    expect(() => mayFinance('accounts', k as FinanceRoleKey, sanitizeFinance({}))).not.toThrow()
    expect(mayFinance('accounts', k as FinanceRoleKey, sanitizeFinance({}))).toBe(false)
  })
})
