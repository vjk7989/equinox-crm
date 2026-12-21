import { describe, expect, it } from 'vitest'
import type { BankFormat } from '../../functions/src/crm/financeSettingsLib'
import { PREVIEW_LINES, candidateLabel, canImport, hasSuggestion, importMessage, lineCounts, linesIn, previewStatement, viewOf, type Row } from './bankClient'

const format: BankFormat = { id: 'f', label: 'F', skipRows: 1, dateCol: 0, dateFormat: 'DD/MM/YYYY', narrationCol: 1, refCol: 2, debitCol: 3, creditCol: 4, balanceCol: null, archived: false }
const head = 'Date,Narration,Ref,Debit,Credit\n'
const body = (n: number) => Array.from({ length: n }, (_, i) => `01/04/2026,Payment ${i},R${i},${i + 1}.00,`).join('\n')

describe('previewStatement', () => {
  it('shows at most 10 lines and counts all', () => {
    const p = previewStatement(head + body(25), format)
    expect(p.lines).toHaveLength(25)
    expect(p.sample).toHaveLength(PREVIEW_LINES)
    expect(p.errors).toEqual([])
    expect(p.debitPaise).toBe(Array.from({ length: 25 }, (_, i) => (i + 1) * 100).reduce((a, b) => a + b, 0))
    expect(canImport(p)).toBe(true)
  })
  it('reports row errors and blocks the import', () => {
    const p = previewStatement(head + '99/99/2026,Bad date,R,1.00,\n01/04/2026,Both,R,1.00,2.00\n01/04/2026,Fine,R,5.00,', format)
    expect(p.errors.length).toBe(2)
    expect(p.lines).toHaveLength(1)
    expect(canImport(p)).toBe(false)
  })
  it('flags an empty file, a missing format and a file with no lines', () => {
    expect(previewStatement('  ', format).problem).toMatch(/empty/)
    expect(previewStatement(head + body(1), undefined).problem).toMatch(/format/)
    expect(canImport(previewStatement(head, format))).toBe(false)
  })
  it('credits are summed separately', () => {
    const p = previewStatement(head + '01/04/2026,In,R,,10.50', format)
    expect(p.creditPaise).toBe(1050)
    expect(p.debitPaise).toBe(0)
  })
})

describe('reconcile views', () => {
  const lines: Row[] = [
    { id: 'a', status: 'unmatched', suggestion: { candidateId: 'crm_receipts/r1' }, date: '2026-04-01' },
    { id: 'b', status: 'unmatched', suggestion: null, date: '2026-04-02' },
    { id: 'c', status: 'matched', match: 'crm_commission_payouts/p1', date: '2026-04-03' },
    { id: 'd', status: 'ignored', date: '2026-04-04' },
    { id: 'e', status: 'unmatched', suggestion: null, archived: true, date: '2026-04-05' },
  ]
  it('maps a line to its view', () => {
    expect(viewOf(lines[0])).toBe('suggested')
    expect(viewOf(lines[1])).toBe('unmatched')
    expect(viewOf(lines[2])).toBe('matched')
    expect(viewOf(lines[3])).toBe('ignored')
    expect(hasSuggestion(lines[1])).toBe(false)
  })
  it('counts and lists per view, leaving out archived lines', () => {
    expect(lineCounts(lines)).toEqual({ suggested: 1, unmatched: 1, matched: 1, ignored: 1 })
    expect(linesIn(lines, 'unmatched').map(l => l.id)).toEqual(['b'])
  })
  it('names the matched record', () => {
    expect(candidateLabel('crm_receipts/r1')).toBe('Receipt r1')
    expect(candidateLabel('crm_commission_payouts/p1')).toBe('Commission payout p1')
    expect(candidateLabel('other/x')).toBe('other x')
  })
})

describe('importMessage', () => {
  it('reads counts', () => expect(importMessage({ imported: 1, duplicates: 2, suggested: 0 })).toBe('1 new line imported, 2 duplicates skipped, 0 matched by suggestion.'))
})
