// The browser's marketing calls against the real server functions on an in-memory Firestore, and the Approvals page that shows the result.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ADMIN, call, docs, firestoreMock, MARKETER, reset, rowsOf, settings } from './mktFirestore.testutil'

type Obj = Record<string, any>
const state = vi.hoisted(() => ({ who: '', route: {} as Record<string, unknown>, rows: [] as any[] }))
vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', () => firestoreMock)
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (first: unknown, second?: unknown) => second ?? first }
})
vi.mock('../../../src/firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => async (data: unknown) => {
    try { return { data: await call(state.route[name], state.who, data) } } catch (error: any) { throw { code: `functions/${error.code}`, message: error.message } }
  },
}))
vi.mock('../../../src/crm/approvalsClient', async original => ({ ...(await original<object>()), useApprovals: () => ({ rows: state.rows, failed: false, loading: false }) }))

const { mktBudgetSet, mktReallocationRequest } = await import('./budgets')
const { mktReport } = await import('./report')
const { DEFAULT_MARKETING } = await import('./mktLib')
const { loadReport, requestReallocation, setBudget } = await import('../../../src/marketing/marketingClient')
const { parseApproval } = await import('../../../src/crm/approvalsClient') as any
const { ApprovalsPage } = await import('../../../src/pages/Approvals')
const { CrmContext } = await import('../../../src/crm/context')
const { ROLES } = await import('../../../src/auth/roles')
state.route = { mktBudgetSet, mktReallocationRequest, mktReport }

const page = () => {
  state.rows = rowsOf('approvals').map(({ id, ...data }) => (parseApproval ? parseApproval(id, data) : { id, ...data }))
  const role = ROLES.find(item => item.id === 'admin')!
  return renderToStaticMarkup(createElement(CrmContext.Provider, { value: { user: { email: ADMIN, name: 'Admin' }, role, notify: () => undefined } as never }, createElement(ApprovalsPage)))
}
beforeEach(() => { reset(); state.who = ADMIN })

describe('budget moves on the Approvals page', () => {
  it('are in rupees and paise, with no way to approve a lower amount', async () => {
    expect((await setBudget({ month: '2026-12', channelId: 'google', paise: 20_000_000 })).ok).toBe(true)
    state.who = MARKETER
    expect(await requestReallocation({ month: '2026-12', fromChannelId: 'google', toChannelId: 'website', paise: 12_345_650, reason: 'r' })).toMatchObject({ ok: true })
    const out = page()
    expect(out).toContain('Marketing budget move')
    expect(out).toContain('₹1,23,456.50')
    expect(out).not.toContain('12345650')
    expect(out).not.toContain('Approve a lower amount')
  })
  it('name the channels as the admin did', async () => {
    settings({ permissions: { marketingRoles: ['marketing'] }, marketing: { ...DEFAULT_MARKETING, channels: [...DEFAULT_MARKETING.channels, { id: 'custom-1', label: 'Radio Mirchi', active: true, metaSynced: false }] } })
    await setBudget({ month: '2026-12', channelId: 'google', paise: 1000 })
    expect(await requestReallocation({ month: '2026-12', fromChannelId: 'google', toChannelId: 'custom-1', paise: 1000, reason: 'r' })).toMatchObject({ ok: true })
    expect(page()).toContain('Radio Mirchi')
  })
})

describe('a budget outside the months on screen', () => {
  it('can be set and then changed from the default six months', async () => {
    const dialogSave = async (month: string, paise: number) => {
      // As BudgetDialog does it for a month that is not on screen: that month is loaded for its version.
      const report = (await loadReport(month, month, '')) as { ok: true; data: Obj }
      const existing = report.data.budgets.find((item: Obj) => item.month === month && item.channelId === 'google')
      return setBudget({ month, channelId: 'google', paise, reason: '', ...(existing ? { version: existing.version } : {}) })
    }
    expect(await dialogSave('2027-01', 1000)).toMatchObject({ ok: true })
    expect(await dialogSave('2027-01', 2000)).toMatchObject({ ok: true })
    expect(docs.get('mkt_budgets/2027-01_google')?.paise).toBe(2000)
  })
  it('two admins changing one budget: the second is told why, in the server’s words', async () => {
    await setBudget({ month: '2026-12', channelId: 'google', paise: 1000 })
    await setBudget({ month: '2026-12', channelId: 'google', paise: 2000, version: 1 })
    const second = await setBudget({ month: '2026-12', channelId: 'google', paise: 3000, version: 1 })
    expect(docs.get('mkt_budgets/2026-12_google')?.paise).toBe(2000)
    expect(second).toMatchObject({ ok: false, error: expect.stringContaining('Reload') })
  })
})
