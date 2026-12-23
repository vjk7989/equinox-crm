import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Row } from './financeClient'

const state = vi.hoisted(() => ({ bills: [] as Record<string, unknown>[] }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn(), doc: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../crm/context', () => ({ useCrm: () => ({ user: { email: 'a@x.com', name: 'A' }, role: { id: 'admin', label: 'Admin' }, notify: () => {} }) }))
vi.mock('./financeClient', async importOriginal => ({
  ...await importOriginal<typeof import('./financeClient')>(),
  useCollection: (name: string) => ({ rows: name === 'crm_bills' ? state.bills : [], loading: false, failed: false, retry: () => {} }),
}))

const { billSaved, BillCancelDialog, DuplicateMark } = await import('./BillDialog')
const { PayablesPage } = await import('../pages/Payables')

const NOTE = 'Bill SRP/BILL/2026-27/0007 from this vendor has the same date and total'
const bill = (extra: Record<string, unknown> = {}) => ({ id: 'b1', number: 'SRP/BILL/2026-27/0008', vendorId: 'v1', projectId: 'p1', billDate: '2026-12-01', dueOn: '2026-12-31', netPayablePaise: 100_000, status: 'open', ...extra }) as Row
const page = (row: Row) => { state.bills = [row]; return renderToStaticMarkup(createElement(PayablesPage)) }
const cancel = (row: Row) => renderToStaticMarkup(createElement(BillCancelDialog, { bill: row, onClose: () => {}, onDone: () => {} }))

describe('after saving', () => {
  const saved = { number: 'B/8', status: 'open' }
  it('says only that it was recorded when there is no warning, held or not', () => {
    expect(billSaved(saved)).toEqual({ message: 'Bill B/8 recorded.', stays: false })
    expect(billSaved({ ...saved, holdReason: 'Billed more than received' })).toEqual({ message: 'Bill B/8 recorded.', stays: false })
    expect(billSaved({ ...saved, status: 'pending-approval' })).toEqual({ message: 'Bill B/8 recorded. It is over budget and waits for approval.', stays: false })
  })
  it('names the other bill and stays', () => {
    expect(billSaved({ ...saved, warning: NOTE })).toEqual({ message: `Bill B/8 recorded. Check it: ${NOTE}.`, stays: true })
  })
  it('says it is on hold when the duplicate is held', () => {
    expect(billSaved({ ...saved, warning: NOTE, holdReason: NOTE })).toEqual({ message: `Bill B/8 recorded. It is on hold and cannot be paid: ${NOTE}.`, stays: true })
  })
})

describe('the mark on the bill', () => {
  it('shows with its note in the list and the dialog', () => {
    for (const html of [page(bill({ duplicateNote: NOTE })), cancel(bill({ duplicateNote: NOTE }))]) {
      expect(html).toContain('Possible duplicate')
      expect(html).toContain(NOTE)
    }
  })
  it('adds nothing to a bill without a note', () => {
    expect(renderToStaticMarkup(createElement(DuplicateMark, { bill: bill() }))).toBe('')
    expect(page(bill())).not.toContain('pay-dup')
    expect(cancel(bill())).not.toContain('pay-dup')
  })
})
