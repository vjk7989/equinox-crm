import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn(), doc: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))

const { periodKey } = await import('../../functions/src/crm/budgetLib')
const { BudgetDialog } = await import('./BudgetDialog')
const { BudgetPanel } = await import('./BudgetPanel')
const fc = await import('./financeClient')
type Row = import('./financeClient').Row

const K = { entityId: 'e1', projectId: 'p1', departmentId: 'd1', headId: 'h1' }
const budget = (amountPaise: number, extra: Record<string, unknown> = {}) => ({ id: 'b1', ...K, periodKey: '2026-27', amountPaise, revisions: [], ...extra }) as Row
const bill = (taxablePaise: number, extra: Record<string, unknown> = {}) => ({ id: `x${taxablePaise}`, ...K, billDate: '2026-12-01', taxablePaise, status: 'open', ...extra }) as Row

describe('budget tone', () => {
  it('is ok below 80%, warn from 80% to the limit, bad over it', () => {
    const tone = (actual: number) => fc.budgetTone({ budgetPaise: 1000, actualPaise: actual, unbudgeted: false })
    expect(tone(790)).toBe('good')
    expect(tone(800)).toBe('warn')
    expect(tone(1000)).toBe('warn')
    expect(tone(1001)).toBe('bad')
  })
  it('reads the admin threshold', () => {
    const line = { budgetPaise: 1000, actualPaise: 600, unbudgeted: false }
    expect(fc.budgetTone(line)).toBe('good')
    expect(fc.budgetTone(line, 5000)).toBe('warn')
    expect(fc.budgetTone({ ...line, actualPaise: 1000 }, 10_000)).toBe('warn')
    expect(fc.budgetTone({ ...line, actualPaise: 1001 }, 10_000)).toBe('bad')
  })
  it('flags spend with no budget and mutes an empty line', () => {
    expect(fc.budgetTone({ budgetPaise: 0, actualPaise: 500, unbudgeted: true })).toBe('warn')
    expect(fc.budgetTone({ budgetPaise: 0, actualPaise: 0, unbudgeted: true })).toBe('mute')
  })
})

describe('budget grid', () => {
  it('counts the server way: taxable amounts, not cancelled or rejected, in the period and project only', () => {
    const grid = fc.budgetGrid(
      [budget(10_000_000), budget(5_000_000, { id: 'b2', projectId: 'p2' }), budget(7_000_000, { id: 'b3', periodKey: '2027-28' })],
      [bill(2_000_000), bill(3_000_000, { status: 'cancelled' }), bill(4_000_000, { status: 'rejected' }), bill(1_000_000, { projectId: 'p2' }), bill(6_000_000, { billDate: '2027-05-01' })],
      { projectId: 'p1', period: 'year', key: '2026-27' },
    )
    expect(grid.size).toBe(1)
    expect(grid.get('d1|h1')).toMatchObject({ budgetPaise: 10_000_000, actualPaise: 2_000_000, usedBp: 2000, unbudgeted: false })
  })
  it('shows spend without a budget as unbudgeted', () => {
    const grid = fc.budgetGrid([], [bill(500_000)], { projectId: 'p1', period: 'year', key: '2026-27' })
    expect(grid.get('d1|h1')).toMatchObject({ unbudgeted: true, actualPaise: 500_000 })
  })
  it('uses the same period keys as the server', () => {
    expect(fc.currentPeriodKey('quarter', '2026-12-21')).toBe(periodKey('2026-12-21', 'quarter'))
    expect(fc.currentPeriodKey('quarter', '2026-12-21')).toBe('2026-27-Q3')
  })
})

describe('period picker', () => {
  it('lists years, quarters and months in the server key format, including today', () => {
    for (const period of ['year', 'quarter', 'month'] as const) {
      const keys = fc.periodOptions(period, '2026-12-21').map(option => option.key)
      expect(keys).toContain(fc.currentPeriodKey(period, '2026-12-21'))
      expect(new Set(keys).size).toBe(keys.length)
    }
    expect(fc.periodOptions('year', '2026-12-21').map(option => option.key)).toEqual(['2025-26', '2026-27', '2027-28'])
    expect(fc.periodOptions('quarter', '2026-12-21')).toHaveLength(12)
    expect(fc.periodOptions('month', '2026-12-21')).toHaveLength(36)
    expect(fc.periodOptions('month', '2026-12-21')[0]).toEqual({ key: '2025-04', label: 'Apr 2025' })
    expect(fc.periodOptions('month', '2026-12-21')[11].key).toBe('2026-03')
  })
})

describe('budget revisions', () => {
  it('lists history newest first and leaves the stored list alone', () => {
    const stored = [{ at: '2026-12-01T00:00:00Z', by: 'a@x.com', fromPaise: null, toPaise: 100 }, { at: '2026-12-05T00:00:00Z', by: 'b@x.com', fromPaise: 100, toPaise: 200, reason: 'more work' }]
    const row = budget(200, { revisions: stored })
    expect(fc.revisionsOf(row).map(item => item.toPaise)).toEqual([200, 100])
    expect(stored.map(item => item.toPaise)).toEqual([100, 200])
    expect(fc.revisionsOf(undefined)).toEqual([])
  })
  it('checks the typed rupees', () => {
    expect(fc.budgetProblem('')).toBe('Enter an amount in rupees')
    expect(fc.budgetProblem('-5')).toBe('A budget cannot be negative')
    expect(fc.budgetProblem('abc')).toBe('Amount is not valid')
    expect(fc.budgetProblem('1,00,000.50')).toBe('')
  })
  it('sends rupees as typed and the reason only when given', async () => {
    const { httpsCallable } = await import('firebase/functions')
    const sent: Record<string, unknown>[] = []
    vi.mocked(httpsCallable).mockReturnValue((async (data: Record<string, unknown>) => { sent.push(data); return { data: { id: 'x', amountPaise: 10_000_050 } } }) as never)
    await fc.setBudget({ projectId: 'p1', departmentId: 'd1', headId: 'h1', periodKey: '2026-27', amount: ' 1,00,000.50 ', reason: ' ' })
    await fc.setBudget({ projectId: 'p1', departmentId: 'd1', headId: 'h1', periodKey: '2026-27', amount: '5', reason: ' more work ' })
    expect(sent[0]).toEqual({ projectId: 'p1', departmentId: 'd1', headId: 'h1', periodKey: '2026-27', amount: '1,00,000.50' })
    expect(sent[1].reason).toBe('more work')
  })
})

describe('budget screens', () => {
  const items = (...ids: string[]) => ids.map(id => ({ id, label: id.toUpperCase() }))
  it('renders the grid with % used and the period picker', () => {
    const html = renderToStaticMarkup(createElement(BudgetPanel, { period: 'year', warnBp: 8000, projects: items('p1'), departments: items('d1'), heads: items('h1'), budgets: [], bills: [], loading: false, failed: false, retry: () => {}, canSet: true, notify: () => {} }))
    expect(html).toContain('Period')
    expect(html).toContain('Project')
    expect(html).toContain('D1')
    expect(html).toContain('H1')
  })
  it('renders the dialog with its history', () => {
    const row = budget(200_000, { revisions: [{ at: '2026-12-01T00:00:00Z', by: 'a@x.com', fromPaise: null, toPaise: 200_000, reason: 'start' }] })
    const html = renderToStaticMarkup(createElement(BudgetDialog, { title: 'D1, H1', projectId: 'p1', departmentId: 'd1', headId: 'h1', periodKey: '2026-27', budget: row, onClose: () => {}, onDone: () => {} }))
    expect(html).toContain('Revise budget: D1, H1')
    expect(html).toContain('History')
    expect(html).toContain('start')
  })
  it('offers Set budget for an empty line', () => {
    const html = renderToStaticMarkup(createElement(BudgetDialog, { title: 'D1, H1', projectId: 'p1', departmentId: 'd1', headId: 'h1', periodKey: '2026-27', budget: undefined, onClose: () => {}, onDone: () => {} }))
    expect(html).toContain('Set budget: D1, H1')
    expect(html).toContain('No budget is set for this line yet.')
  })
})
