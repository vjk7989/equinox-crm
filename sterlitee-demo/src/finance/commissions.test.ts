import { describe, expect, it } from 'vitest'
import type { StatementRow } from '../../functions/src/crm/commissionLib'
import { cleanReason, partnerNameOf, clawbackOf, groupByPartner, previewPayout, safeCommission, statementCsv, statusOf, type Row } from './commissionsClient'

const entry = (id: string, over: Partial<Row> = {}): Row => ({ id, partnerId: 'P1', bookingId: `B-${id}`, kind: 'accrual', accruedPaise: 100000, appliedPaise: 0, status: 'eligible', payoutId: '', archived: false, ...over })
const claw = (id: string, paise: number, over: Partial<Row> = {}): Row => entry(id, { kind: 'clawback', accruedPaise: paise, ...over })

describe('status mapping', () => {
  it('maps server status to the badge', () => {
    expect(statusOf(entry('a', { status: 'accrued' }))).toBe('accrued')
    expect(statusOf(entry('a', { status: 'eligible' }))).toBe('payable')
    expect(statusOf(entry('a', { status: 'in-payout' }))).toBe('in-payout')
    expect(statusOf(entry('a', { status: 'paid' }))).toBe('paid')
    expect(statusOf(claw('c', 5000))).toBe('clawback')
    expect(statusOf(entry('a', { status: 'reversed' }))).toBe('reversed')
  })
  it('treats a negative adjustment as a clawback', () => {
    expect(statusOf(entry('n', { kind: 'adjustment', accruedPaise: -2000 }))).toBe('clawback')
    expect(clawbackOf(entry('n', { kind: 'adjustment', accruedPaise: -2000 }))).toBe(2000)
  })
})

describe('grouping and totals', () => {
  const rows = [
    entry('1', { accruedPaise: 100000, status: 'accrued' }),
    entry('2', { accruedPaise: 200000 }),
    entry('3', { accruedPaise: 300000, status: 'in-payout', payoutId: 'x' }),
    entry('4', { accruedPaise: 400000, status: 'paid' }),
    claw('5', 50000),
    entry('6', { partnerId: 'P2', accruedPaise: 70000 }),
    entry('7', { accruedPaise: 999, status: 'reversed' }),
    entry('8', { accruedPaise: 999, archived: true }),
  ]
  it('groups by partner with totals', () => {
    const groups = groupByPartner(rows)
    expect(groups.map(g => g.partnerId)).toEqual(['P1', 'P2'])
    const p1 = groups[0]
    expect(p1).toMatchObject({ accruedPaise: 1000000, payablePaise: 200000, inPayoutPaise: 300000, paidPaise: 400000, openClawbackPaise: 50000 })
    expect(p1.entries).toHaveLength(6)
    expect(groups[1]).toMatchObject({ accruedPaise: 70000, payablePaise: 70000, openClawbackPaise: 0 })
  })
  it('is empty with no entries', () => expect(groupByPartner([])).toEqual([]))
})

describe('payout preview', () => {
  it('nets clawbacks off the selected entries', () => {
    const rows = [entry('1', { accruedPaise: 100000 }), entry('2', { accruedPaise: 200000 }), claw('c', 50000)]
    expect(previewPayout(rows, ['1', '2'])).toEqual({ grossPaise: 300000, clawbackAppliedPaise: 50000, netPaise: 250000, clawbackCarriedPaise: 0 })
    expect(previewPayout(rows, ['1']).netPaise).toBe(50000)
  })
  it('carries a partial clawback forward', () => {
    const rows = [entry('1', { accruedPaise: 30000 }), claw('c', 100000, { appliedPaise: 20000 })]
    expect(previewPayout(rows, ['1'])).toEqual({ grossPaise: 30000, clawbackAppliedPaise: 30000, netPaise: 0, clawbackCarriedPaise: 50000 })
  })
  it('ignores entries that are not payable or not selected', () => {
    const rows = [entry('1', { status: 'accrued' }), entry('2', { payoutId: 'x' })]
    expect(previewPayout(rows, ['1', '2']).grossPaise).toBe(0)
  })
})

describe('statement CSV', () => {
  const row = (over: Partial<StatementRow>): StatementRow => ({ id: 'r', date: '2026-04-01', kind: 'accrual', amountPaise: 100, debitPaise: 0, creditPaise: 123456, balancePaise: 123456, ...over })
  it('prefixes formula starts in text cells and leaves numbers alone', () => {
    const csv = statementCsv([
      row({ ref: '=SUM(A1)' }), row({ ref: '+91' }), row({ ref: '-cmd' }), row({ ref: '@x' }), row({ ref: '\tx' }), row({ ref: '\rx' }),
      row({ ref: 'B-1', balancePaise: -5000, debitPaise: 5000, creditPaise: 0 }),
    ])
    const lines = csv.split('\r\n')
    expect(lines[1]).toContain("'=SUM(A1)")
    expect(lines[2]).toContain("'+91")
    expect(lines[3]).toContain("'-cmd")
    expect(lines[4]).toContain("'@x")
    expect(csv).toContain("'\tx")
    expect(csv).toContain("\"'\rx\"")
    expect(lines[lines.length - 2]).toBe('2026-04-01,Accrual,B-1,50.00,0.00,-50.00')
  })
  it('quotes commas and quotes', () => {
    expect(statementCsv([{ id: 'r', date: '2026-04-01', kind: 'payout', amountPaise: 1, debitPaise: 1, creditPaise: 0, balancePaise: 0, ref: 'a,"b"' }])).toContain('"a,""b"""')
  })
})

describe('empty rules', () => {
  it('has no default rule', () => {
    expect(safeCommission(undefined).rules).toEqual([])
    expect(safeCommission({ rules: 'bad' }).rules).toEqual([])
  })
})

describe('partner names', () => {
  const list = [{ id: 'cp-1', label: 'Sunrise Realty' }]
  it('prefers a name stored on the entry', () => expect(partnerNameOf('cp-1', [entry('1', { partnerId: 'cp-1', partnerName: ' Stored Name ' })], list)).toBe('Stored Name'))
  it('matches the channel partner list by id or label', () => {
    expect(partnerNameOf('cp-1', [], list)).toBe('Sunrise Realty')
    expect(partnerNameOf('sunrise realty', [], list)).toBe('Sunrise Realty')
  })
  it('falls back to the id', () => expect(partnerNameOf('zzz', [entry('1')], list)).toBe('zzz'))
})

describe('cancel reason', () => {
  it('is required and trimmed', () => {
    expect(cleanReason('   ')).toBeNull()
    expect(cleanReason('')).toBeNull()
    expect(cleanReason('  wrong bank  ')).toBe('wrong bank')
  })
})
