import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

// No DOM renderer: each screen is opened on the tab that shows money owed by replacing its first tab.
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  const tabs: Record<string, string> = { receipts: 'ageing', reconcile: 'cash' }
  const useState = (initial: unknown) => actual.useState((typeof initial === 'string' && tabs[initial]) || (initial as never))
  return { ...actual, default: { ...actual, useState }, useState }
})
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))
const data = vi.hoisted(() => {
  const row = (id: string, bookingId: string, amount: number, due: string) => ({ id, bookingId, amount, paid: 0, status: 'Due', due, milestone: 'Slab' })
  return {
    rows: (name: string, due: string) => ({
      rows: name === 'crm_payments' ? [row('P1', 'B-live', 111000, due), row('P2', 'B-gone', 999000, due)]
        : name === 'crm_bookings' ? [{ id: 'B-gone', status: 'cancelled', archived: true }, { id: 'B-live', status: 'confirmed' }] : [],
      loading: false, failed: false, retry: () => undefined,
    }),
  }
})
vi.mock('../crm/context', () => ({ useCrm: () => ({ role: { id: 'accounts' }, user: { email: 'acc@x.com' } }) }))
vi.mock('../crm/receivablesClient', async importOriginal => {
  const actual = await importOriginal<typeof import('../crm/receivablesClient')>()
  return { ...actual, useSettings: () => actual.settingsOf(undefined), useCollection: (name: string) => data.rows(name, '2026-12-01') }
})
vi.mock('../finance/cashFlowClient', async importOriginal => ({ ...await importOriginal<object>(), useCollection: (name: string) => data.rows(name, '2027-01-15') }))
vi.mock('../finance/bankClient', async importOriginal => ({ ...await importOriginal<object>(), useBankLines: () => ({ rows: [], loading: false, failed: false, retry: () => undefined }) }))

const { Receivables } = await import('./Receivables')
const { BankCash } = await import('./BankCash')

describe('screens and cancelled bookings', () => {
  beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-23T06:00:00Z')) })
  afterAll(() => { vi.useRealTimers() })
  it('Receivables ageing counts only the live booking', () => {
    const html = renderToStaticMarkup(h(Receivables))
    expect(html).toContain('₹1,11,000')
    expect(html).not.toMatch(/9,99,000|11,10,000/)
  })
  it('Bank and cash forecast expects only the live booking', () => {
    const html = renderToStaticMarkup(h(BankCash))
    expect(html).toContain('1,11,000')
    expect(html).not.toMatch(/9,99,000|11,10,000/)
  })
})
