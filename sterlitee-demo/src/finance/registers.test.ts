import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))
const { buildRegisters, defaultPeriod, missingLedgers, otherWarnings, periodProblem } = await import('./registersClient')
const { TaxRegistersView } = await import('../pages/TaxRegisters')

const receipts = [
  { id: 'r1', number: 'R-1', receivedOn: '2026-05-10', status: 'active', tax: { taxable: 100000, cgst: 2500, sgst: 2500, igst: 0 } },
  { id: 'r2', number: 'R-2', receivedOn: '2026-05-12', status: 'cancelled', cancelledAt: { toMillis: () => Date.UTC(2026, 5, 20, 6) }, tax: { taxable: 200000, cgst: 5000, sgst: 5000, igst: 0 } },
  { id: 'r3', number: 'R-3', receivedOn: '2026-05-13', status: 'active', mode: 'TDS (26QB)', amountPaise: 10000, reference: 'CH1' },
  { id: 'r4', number: 'R-4', receivedOn: '2026-05-14', status: 'active' },
  { id: 'r5', number: 'OPEN-1', receivedOn: '2026-05-15', status: 'active', opening: true },
  { id: 'r6', number: 'R-2-R', receivedOn: '2026-06-20', reversalOf: 'r2', status: 'active', tax: { taxable: -200000, cgst: -5000, sgst: -5000, igst: 0 } },
]
const bills = [
  { id: 'b1', number: 'B-1', billDate: '2026-05-11', status: 'approved', taxablePaise: 500000, tax: { cgst: 45000, sgst: 45000, igst: 0 }, tdsSection: '194C', tdsPaise: 5000 },
  { id: 'b2', number: 'B-2', billDate: '2026-05-11', status: 'cancelled', taxablePaise: 999, tax: { cgst: 1, sgst: 1, igst: 0 } },
]
const payouts = [{ id: 'p1', number: 'P-1', status: 'paid', paidOn: '2026-08-01', tdsSection: '194H', tdsPaise: 700 }]
const period = { from: '2026-04-01', to: '2027-03-31' }

describe('registers built from stored rows', () => {
  const reg = buildRegisters({ receipts, bills, payouts }, period)
  it('GST output: cancelled receipt reverses in its cancellation month; reversal rows, opening and untaxed receipts are not counted', () => {
    expect(reg.gstOutput.rows.map(row => [row.ref, row.date, row.totalPaise])).toEqual([['R-1', '2026-05-10', 5000], ['R-2', '2026-05-12', 10000], ['R-2', '2026-06-20', -10000]])
    expect(reg.gstOutput.totals).toMatchObject({ taxablePaise: 100000, totalPaise: 5000 })
    expect(reg.untaxedReceipts).toBe(2)
  })
  it('GST input skips cancelled bills and reads taxable from the bill', () => {
    expect(reg.gstInput.rows).toHaveLength(1)
    expect(reg.gstInput.totals).toMatchObject({ taxablePaise: 500000, cgst: 45000, sgst: 45000, totalPaise: 90000 })
  })
  it('TDS payable groups bills and payouts by quarter and section', () => {
    expect(reg.tdsPayable.map(row => [row.quarter, row.section, row.tdsPaise])).toEqual([['Q1', '194C', 5000], ['Q2', '194H', 700]])
  })
  it('TDS receivable counts only buyer TDS with a challan', () => {
    expect(reg.tdsReceivable.totalPaise).toBe(10000)
    expect(buildRegisters({ receipts: [{ ...receipts[2], reference: '' }], bills: [], payouts: [] }, period).tdsReceivable.rows).toEqual([])
  })
  it('the period filters every register', () => {
    const june = buildRegisters({ receipts, bills, payouts }, { from: '2026-06-01', to: '2026-06-30' })
    expect(june.gstOutput.rows.map(row => row.totalPaise)).toEqual([-10000])
    expect(june.gstInput.rows).toEqual([])
  })
})

describe('period and warnings', () => {
  it('defaults to the April-March year of today (IST)', () => {
    expect(defaultPeriod('2027-02-01')).toEqual({ from: '2026-04-01', to: '2027-03-31' })
    expect(defaultPeriod('2026-04-01').from).toBe('2026-04-01')
  })
  it('refuses a bad period like the server does', () => {
    expect(periodProblem('', '2026-01-01')).toMatch(/start and end/)
    expect(periodProblem('2026-02-01', '2026-01-01')).toMatch(/after the end/)
    expect(periodProblem('2026-01-01', '2027-01-02')).toMatch(/at most 366/)
    expect(periodProblem('2026-04-01', '2027-03-31')).toBe('')
  })
  it('lists the server-reported missing ledgers and keeps other notes apart', () => {
    const warnings = ['Not exported, ledger missing: Sales', 'Not exported, mapping missing: Bank - HDFC', '2 receipt(s) with no GST record left out']
    expect(missingLedgers(warnings)).toEqual(['Sales', 'Bank - HDFC'])
    expect(otherWarnings(warnings)).toEqual(['2 receipt(s) with no GST record left out'])
  })
})

describe('tax registers page', () => {
  const props = { entities: [{ id: 'e1', name: 'Sterlitee Infra' }], entityId: 'e1', onEntity: () => undefined, data: { receipts, bills, payouts }, today: '2026-12-21', canExport: true, isAdmin: true }
  const render = (patch: object = {}) => renderToStaticMarkup(h(TaxRegistersView, { ...props, ...patch } as never))
  it('shows the four register tabs, filters, totals and export buttons', () => {
    const out = render()
    for (const label of ['GST output', 'GST input', 'TDS payable', 'TDS receivable', 'Company', 'Export CSV', 'Tally Prime XML', 'Zoho bills', 'Zoho customer payments', 'Zoho vendor payments']) expect(out).toContain(label)
    expect(out).toContain('R-1')
  })
  it('loading and error states replace the table', () => {
    expect(render({ loading: true })).not.toContain('R-1')
    expect(render({ failed: true, retry: () => undefined })).toContain('Could not load the registers')
  })
  it('disables export without the export permission', () => {
    expect(render({ canExport: false })).toMatch(/disabled=""><span class="ds-btn-label">Export CSV/)
  })
})

describe('source shape', () => {
  const page = readFileSync(new URL('../pages/TaxRegisters.tsx', import.meta.url), 'utf8')
  const client = readFileSync(new URL('./registersClient.ts', import.meta.url), 'utf8')
  it('links admins to Finance settings and imports no server-only module', () => {
    expect(page).toContain('Ledger names')
    expect(page + client).not.toMatch(/node:|firebase-admin/)
    expect(client).toContain("'financeExport'")
  })
})
