import { beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
const state = vi.hoisted(() => ({ docs: new Map<string, Data>(), audit: [] as Data[], sets: [] as { path: string; data: Data; options: unknown }[], actor: {} as Data }))

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => state.actor }))

const db = {
  doc: (path: string) => ({
    get: async () => ({ data: () => state.docs.get(path) }),
    set: async (data: Data, options: unknown) => { state.sets.push({ path, data, options }) },
  }),
  collection: (name: string) => ({ add: async (entry: Data) => { state.audit.push({ collection: name, ...entry }) } }),
}

import { metaManageSave, runMetaManageSave } from './metaManageSave'
import { DEFAULT_META_MANAGE } from './metaManageSettings'

const call = metaManageSave as unknown as (request: { data: Data }) => Promise<Data>
const admin = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
const marketer = { email: 'm@x.com', role: 'marketer', isAdmin: false, isHr: false }
const stored = () => (state.sets[0]?.data as { doc: { metaManage: typeof DEFAULT_META_MANAGE } } | undefined)?.doc.metaManage

beforeEach(() => {
  state.docs.clear()
  state.audit.length = 0
  state.sets.length = 0
  state.actor = marketer
  state.docs.set('shared_documents/crm_settings', { doc: { permissions: { marketingRoles: ['marketer'] }, metaManage: { guardrails: { approvalAbovePct: 15 }, alerts: { dailySpendCap: 2500 }, future: 1 } } })
})

describe('metaManageSave', () => {
  it('refuses people without marketing access', async () => {
    state.actor = { email: 'e@x.com', role: 'executive', isAdmin: false }
    await expect(call({ data: { forms: {} } })).rejects.toMatchObject({ code: 'permission-denied' })
    expect(state.sets).toHaveLength(0)
  })

  it('a marketing user changes forms and campaign only, and guardrails and alerts stay as stored', async () => {
    const result = await call({ data: { forms: { privacyLinkText: 'Our policy' }, campaign: { radiusKm: 30 }, guardrails: { approvalAbovePct: 900 }, alerts: { dailySpendCap: 1 } } })
    expect(result).toEqual({ saved: true, changed: ['forms', 'campaign'] })
    expect(state.sets[0].options).toEqual({ merge: true })
    expect(stored()?.forms.privacyLinkText).toBe('Our policy')
    expect(stored()?.campaign.radiusKm).toBe(30)
    expect(Object.keys(stored() ?? {}).sort()).toEqual(['campaign', 'forms'])
  })

  it('an admin can change guardrails and alerts too', async () => {
    state.actor = admin
    await call({ data: { guardrails: { approvalAbovePct: 40 }, alerts: { dailySpendCap: 5000 } } })
    expect(stored()?.guardrails.approvalAbovePct).toBe(40)
    expect(stored()?.alerts.dailySpendCap).toBe(5000)
  })

  it('sanitizes what it stores', async () => {
    await call({ data: { forms: { privacyUrl: 'javascript:alert(1)' }, campaign: { radiusKm: 5000 } } })
    expect(stored()).not.toHaveProperty('forms')
    expect(stored()?.campaign.radiusKm).toBe(80)
  })

  it('writes a settings audit row listing the changed keys', async () => {
    await call({ data: { campaign: { defaultDailyBudget: 1500 } } })
    expect(state.audit).toHaveLength(1)
    expect(state.audit[0]).toMatchObject({ collection: 'meta_audit', by: 'm@x.com', role: 'marketer', source: 'user', action: 'settings', level: 'settings', result: 'ok', before: { campaign: { defaultDailyBudget: 1000 } }, after: { campaign: { defaultDailyBudget: 1500 } } })
    expect(Object.keys(state.audit[0].after as Data)).toEqual(['campaign'])
  })

  it('an unchanged save writes nothing', async () => {
    expect(await runMetaManageSave(db as never, marketer as never, { forms: DEFAULT_META_MANAGE.forms })).toEqual({ saved: true, changed: [] })
    expect(state.sets).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('an empty request is invalid-argument', async () => {
    await expect(call({ data: {} })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call({ data: { guardrails: { approvalAbovePct: 1 } } })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
