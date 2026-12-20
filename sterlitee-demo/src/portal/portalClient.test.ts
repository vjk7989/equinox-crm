import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const queries: { name: string; filters: unknown[][] }[] = []
vi.mock('../firebase', () => ({ app: { options: { storageBucket: 'bucket.test' } }, auth: {}, db: {}, functions: {} }))
vi.mock('firebase/auth', () => ({ isSignInWithEmailLink: () => false, onAuthStateChanged: () => () => {}, sendSignInLinkToEmail: vi.fn(), signInWithEmailAndPassword: vi.fn(), signInWithEmailLink: vi.fn(), signOut: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => vi.fn() }))
vi.mock('firebase/firestore', () => ({
  collection: (_db: unknown, name: string) => ({ name }),
  where: (...args: unknown[]) => args,
  query: (source: { name: string }, ...filters: unknown[][]) => { queries.push({ name: source.name, filters }); return { name: source.name } },
  getDocs: async () => ({ docs: [] }),
}))

import { documentUrl, isPortalHash, loadPortalData, scheduleSummary, visibleReceipts, type PortalData } from './portalClient'

beforeEach(() => { queries.length = 0 })

describe('portal route', () => {
  it('only #/portal opens the portal', () => {
    expect(isPortalHash('#/portal')).toBe(true)
    expect(isPortalHash('#/portal/receipts')).toBe(true)
    expect(isPortalHash('#/portals')).toBe(false)
    expect(isPortalHash('#/leads')).toBe(false)
    expect(isPortalHash('')).toBe(false)
  })
})

describe('portal reads', () => {
  it('every query filters on the buyer; documents also on portalVisible and archived', async () => {
    await loadPortalData('C1')
    expect(queries.map(item => item.name).sort()).toEqual(['crm_bookings', 'crm_demands', 'crm_design_changes', 'crm_documents', 'crm_receipts', 'crm_service_requests'])
    for (const item of queries) expect(item.filters).toContainEqual(['customerId', '==', 'C1'])
    expect(queries.find(item => item.name === 'crm_documents')?.filters).toEqual(expect.arrayContaining([['portalVisible', '==', true], ['archived', '==', false]]))
  })
  it('the portal reads no staff collections', () => {
    const source = readFileSync(new URL('./portalClient.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/crm_payments|crm_leads|crm_deals|shared_documents|allowlist/)
  })
})

const data: PortalData = {
  bookings: [{ id: 'B1', agreedValuePaise: 1000000 }],
  receipts: [
    { id: 'R1', bookingId: 'B1', status: 'active', amountPaise: 300000 },
    { id: 'R2', bookingId: 'B1', status: 'active', amountPaise: 100000, opening: true },
    { id: 'R3', bookingId: 'B1', status: 'cancelled', amountPaise: 500000 },
    { id: 'R4', bookingId: 'B2', status: 'active', amountPaise: 900000 },
  ],
  demands: [{ id: 'D2', bookingId: 'B1', status: 'open', dueOn: '2027-03-01', amountPaise: 200000 }, { id: 'D1', bookingId: 'B1', status: 'open', dueOn: '2027-02-01', amountPaise: 100000 }, { id: 'D0', bookingId: 'B1', status: 'closed', dueOn: '2027-01-01', amountPaise: 1 }],
  documents: [], services: [], designChanges: [],
}

describe('payment schedule summary', () => {
  it('counts active receipts of the booking (opening balance included), and the earliest open demand', () => {
    expect(scheduleSummary(data, 'B1')).toEqual({ agreedPaise: 1000000, receivedPaise: 400000, balancePaise: 600000, nextDue: { dueOn: '2027-02-01', amountPaise: 100000 } })
  })
  it('opening-balance receipts are never listed to the buyer', () => {
    expect(visibleReceipts(data).map(row => row.id)).toEqual(['R1', 'R3', 'R4'])
  })
})

describe('documents', () => {
  it('links to the stored PDF with its token', () => {
    expect(documentUrl({ id: 'd', pdfPath: 'crm-documents/B1/a b.pdf', pdfToken: 't k' })).toBe('https://firebasestorage.googleapis.com/v0/b/bucket.test/o/crm-documents%2FB1%2Fa%20b.pdf?alt=media&token=t%20k')
  })
})
