import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../firebase', () => ({ auth: {}, db: {}, functions: {}, storage: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_: unknown, name: string) => (data: unknown) => api.call(name, data) }))

const client = await import('./partnersClient')

beforeEach(() => { api.call.mockReset(); api.call.mockResolvedValue({ data: {} }) })

describe('staff side calls', () => {
  it('send what the callables expect', async () => {
    await client.partnerRecords('p1')
    await client.createLogin({ partnerId: 'p1', username: 'asha', name: 'Asha', tempPassword: 'twelve characters' })
    await client.resetLogin('u1', 'twelve characters')
    await client.setLoginActive('u1', false)
    await client.saveStaff('p1', [])
    await client.rejectClaim('c1', 'Wrong month')
    await client.terminateAgency('p1', 'Contract over')
    await client.partnerRanking({ from: '2026-10', to: '2026-12', projectId: '' })
    expect(api.call.mock.calls).toEqual([
      ['partnerRecords', { partnerId: 'p1' }],
      ['partnerLoginCreate', { partnerId: 'p1', username: 'asha', name: 'Asha', tempPassword: 'twelve characters' }],
      ['partnerLoginReset', { uid: 'u1', tempPassword: 'twelve characters' }],
      ['partnerLoginSetActive', { uid: 'u1', active: false }],
      ['agencyStaffSave', { partnerId: 'p1', staff: [] }],
      ['agencyClaimReject', { id: 'c1', reason: 'Wrong month' }],
      ['agencyTerminate', { id: 'p1', reason: 'Contract over' }],
      ['partnerRanking', { from: '2026-10', to: '2026-12', projectId: '' }],
    ])
  })
})
