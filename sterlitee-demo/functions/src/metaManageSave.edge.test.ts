import { beforeEach, describe, expect, it, vi } from 'vitest'

// Edge cases for runMetaManageSave / the metaManageSave callable. The fake doc store deep-merges like Firestore set(..., {merge:true}).
type Data = Record<string, unknown>
const state = vi.hoisted(() => ({ docs: new Map<string, Data>(), audit: [] as Data[], sets: [] as { path: string; data: Data; options: unknown }[], actor: {} as Data }))

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => state.actor }))

const isPlain = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value)
const deepMerge = (target: Data, source: Data): Data => {
  const out: Data = { ...target }
  for (const [key, value] of Object.entries(source)) {
    const next = isPlain(value) && isPlain(out[key]) && Object.hasOwn(out, key) ? deepMerge(out[key] as Data, value) : value
    Object.defineProperty(out, key, { value: next, enumerable: true, writable: true, configurable: true })
  }
  return out
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0))
const db = {
  doc: (path: string) => ({
    get: async () => {
      const snapshot = structuredClone(state.docs.get(path))
      await tick()
      return { data: () => snapshot }
    },
    set: async (data: Data, options: { merge?: boolean }) => {
      state.sets.push({ path, data, options })
      state.docs.set(path, options?.merge ? deepMerge(state.docs.get(path) ?? {}, structuredClone(data)) : structuredClone(data))
    },
  }),
  collection: (name: string) => ({ add: async (entry: Data) => { state.audit.push({ collection: name, ...entry }) } }),
}

import { metaManageSave, runMetaManageSave } from './metaManageSave'
import { DEFAULT_META_MANAGE, type MetaManageSettings } from './metaManageSettings'

const call = metaManageSave as unknown as (request: { data: unknown }) => Promise<Data>
const admin = { email: 'a@x.com', role: 'admin', isAdmin: true, isHr: true }
const marketer = { email: 'm@x.com', role: 'marketer', isAdmin: false, isHr: false }
const SETTINGS = 'shared_documents/crm_settings'
const storedManage = () => (state.docs.get(SETTINGS)?.doc as { metaManage?: MetaManageSettings & Data } | undefined)?.metaManage
const seed = (metaManage?: Data) => state.docs.set(SETTINGS, { doc: { permissions: { marketingRoles: ['marketer'] }, ...(metaManage ? { metaManage } : {}) } })

beforeEach(() => {
  state.docs.clear()
  state.audit.length = 0
  state.sets.length = 0
  state.actor = marketer
  seed({ guardrails: { approvalAbovePct: 15, approvalAboveRupees: 2000, hardMaxDailyBudget: 10000 }, alerts: { dailySpendCap: 2500 } })
})

describe('gate (AC: mayRunAdSync)', () => {
  it('an executive, a blank role and a role differing only by case are denied, and nothing is written', async () => {
    for (const role of ['executive', '', ' marketer', 'Marketer']) {
      state.actor = { email: 'e@x.com', role, isAdmin: false }
      await expect(call({ data: { forms: { privacyLinkText: 'x' } } })).rejects.toMatchObject({ code: 'permission-denied' })
    }
    expect(state.sets).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('with no settings doc at all, only admin passes the gate', async () => {
    state.docs.clear()
    await expect(call({ data: { forms: { privacyLinkText: 'x' } } })).rejects.toMatchObject({ code: 'permission-denied' })
    state.actor = admin
    expect(await call({ data: { forms: { privacyLinkText: 'Our policy' } } })).toEqual({ saved: true, changed: ['forms'] })
  })
})

describe('what is merged', () => {
  it('a marketing user sending guardrails or alerts alone gets invalid-argument and nothing written', async () => {
    await expect(call({ data: { guardrails: { approvalAbovePct: 999 }, alerts: { dailySpendCap: 1 } } })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(state.sets).toHaveLength(0)
  })

  it('a marketing user hiding guardrails/alerts inside forms or campaign cannot change the real guardrails or alerts', async () => {
    await call({ data: { forms: { privacyLinkText: 'P', guardrails: { approvalAbovePct: 999 } }, campaign: { radiusKm: 20, guardrails: { hardMaxDailyBudget: 9_999_999 }, alerts: { dailySpendCap: 1 } } } })
    const saved = storedManage()!
    expect(saved.guardrails).toMatchObject({ approvalAbovePct: 15, hardMaxDailyBudget: 10000 })
    expect(saved.alerts.dailySpendCap).toBe(2500)
  })

  it('unknown keys a marketer nests inside forms/campaign are not stored', async () => {
    await call({ data: { forms: { privacyLinkText: 'P', guardrails: { approvalAbovePct: 999 } }, campaign: { radiusKm: 20, guardrails: { hardMaxDailyBudget: 1 } } } })
    const saved = storedManage()! as unknown as { forms: Data; campaign: Data }
    expect(saved.forms.guardrails).toBeUndefined()
    expect(saved.campaign.guardrails).toBeUndefined()
  })

  it('an admin can set guardrails and alerts in the same save as forms', async () => {
    state.actor = admin
    const result = await call({ data: { forms: { privacyLinkText: 'P' }, guardrails: { approvalAbovePct: 30 }, alerts: { dailySpendCap: 4000 } } })
    expect(result.saved).toBe(true)
    expect([...(result.changed as string[])].sort()).toEqual(['alerts', 'forms', 'guardrails'])
  })

  // Behaviour: a section is replaced wholesale, not merged field by field. A partial forms object resets the
  // forms fields it omits to the defaults (stored privacyUrl is lost here). Callers must send the whole section.
  it('a partial section replaces the stored section (omitted fields fall back to defaults)', async () => {
    seed({ forms: { privacyUrl: 'https://custom.example/privacy', privacyLinkText: 'Old' } })
    await call({ data: { forms: { privacyLinkText: 'New' } } })
    expect(storedManage()!.forms.privacyLinkText).toBe('New')
    expect(storedManage()!.forms.privacyUrl).toBe(DEFAULT_META_MANAGE.forms.privacyUrl)
  })

  it('unrelated top-level keys of the stored metaManage survive', async () => {
    seed({ future: { x: 1 }, guardrails: { approvalAbovePct: 15 } })
    await call({ data: { campaign: { radiusKm: 12 } } })
    expect(storedManage()!.future).toEqual({ x: 1 })
  })
})

describe('request shape', () => {
  it('data null, a string, a number or an array is invalid-argument via the callable', async () => {
    for (const data of [null, undefined, 'forms', 5, [{ forms: {} }]]) {
      await expect(call({ data })).rejects.toMatchObject({ code: 'invalid-argument' })
    }
    expect(state.sets).toHaveLength(0)
  })

  it('sections that are null, strings or arrays are not "sent"', async () => {
    await expect(call({ data: { forms: null, campaign: 'x' } })).rejects.toMatchObject({ code: 'invalid-argument' })
    await expect(call({ data: { forms: [], campaign: [1] } })).rejects.toMatchObject({ code: 'invalid-argument' })
  })

  it('an empty-object section counts as sent; it resets that section to defaults (and writes only if that differs)', async () => {
    seed({ campaign: { radiusKm: 30 } })
    expect(await call({ data: { campaign: {} } })).toEqual({ saved: true, changed: ['campaign'] })
    expect(storedManage()!.campaign.radiusKm).toBe(DEFAULT_META_MANAGE.campaign.radiusKm)
  })

  it('__proto__ keys from JSON neither pollute Object.prototype nor smuggle a section', async () => {
    const data = JSON.parse('{"__proto__":{"guardrails":{"approvalAbovePct":999},"forms":{"privacyLinkText":"evil"}},"campaign":{"radiusKm":26,"__proto__":{"polluted":true}}}')
    expect(await call({ data })).toEqual({ saved: true, changed: ['campaign'] })
    expect(({} as Data).polluted).toBeUndefined()
    expect(storedManage()!).not.toHaveProperty('forms')
    expect(storedManage()!.guardrails.approvalAbovePct).toBe(15)
    expect(Object.getPrototypeOf(storedManage()!.campaign)).toBe(Object.prototype)
  })
})

describe('writes and audit', () => {
  it('a stored doc missing entirely: saves over defaults and writes set({doc:{metaManage}}, {merge:true})', async () => {
    state.actor = admin
    state.docs.clear()
    expect(await call({ data: { alerts: { dailySpendCap: 3000 } } })).toEqual({ saved: true, changed: ['alerts'] })
    expect(state.sets).toHaveLength(1)
    expect(state.sets[0].options).toEqual({ merge: true })
    expect(Object.keys(state.sets[0].data)).toEqual(['doc'])
    expect(Object.keys(state.sets[0].data.doc as Data)).toEqual(['metaManage'])
    expect(storedManage()!.forms).toEqual(DEFAULT_META_MANAGE.forms)
  })

  it('a save that only changes values to their sanitized equal writes nothing', async () => {
    seed({ campaign: { radiusKm: 80 } })
    expect(await call({ data: { campaign: { radiusKm: 5000 } } })).toEqual({ saved: true, changed: [] })
    expect(state.sets).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('the audit row holds only the changed sections, not permissions or untouched sections', async () => {
    seed({ guardrails: { approvalAbovePct: 15 }, alerts: { dailySpendCap: 2500 }, secretish: 'keep-out' })
    await call({ data: { campaign: { radiusKm: 22 }, forms: DEFAULT_META_MANAGE.forms } })
    expect(state.audit).toHaveLength(1)
    const row = state.audit[0]
    expect(row).toMatchObject({ collection: 'meta_audit', action: 'settings', level: 'settings', objectName: 'metaManage', result: 'ok' })
    expect(Object.keys(row.before as Data)).toEqual(['campaign'])
    expect(Object.keys(row.after as Data)).toEqual(['campaign'])
    const dump = JSON.stringify(row)
    for (const leak of ['marketingRoles', 'keep-out', 'privacyUrl', 'dailySpendCap']) expect(dump).not.toContain(leak)
  })

  // Behaviour: guardrails are clamped field by field with no cross-check, so hardMax below approvalAboveRupees is stored as sent.
  it('admin lowering hardMaxDailyBudget below approvalAboveRupees is stored as given (no cross-field check)', async () => {
    state.actor = admin
    await call({ data: { guardrails: { approvalAbovePct: 15, approvalAboveRupees: 2000, hardMaxDailyBudget: 500 } } })
    expect(storedManage()!.guardrails).toMatchObject({ approvalAboveRupees: 2000, hardMaxDailyBudget: 500 })
  })

  it('two concurrent saves of different sections both land', async () => {
    seed({ guardrails: { approvalAbovePct: 15 } })
    await Promise.all([
      runMetaManageSave(db as never, marketer as never, { forms: { ...DEFAULT_META_MANAGE.forms, privacyLinkText: 'From A' } }),
      runMetaManageSave(db as never, marketer as never, { campaign: { ...DEFAULT_META_MANAGE.campaign, radiusKm: 33 } }),
    ])
    expect(storedManage()!.campaign.radiusKm).toBe(33)
    expect(storedManage()!.forms.privacyLinkText).toBe('From A')
  })

  it('two concurrent saves of the same section: last write wins, each writes its own audit row', async () => {
    await Promise.all([
      runMetaManageSave(db as never, marketer as never, { campaign: { radiusKm: 11 } }),
      runMetaManageSave(db as never, marketer as never, { campaign: { radiusKm: 44 } }),
    ])
    expect(state.sets).toHaveLength(2)
    expect(state.audit).toHaveLength(2)
    expect(storedManage()!.campaign.radiusKm).toBe(44)
  })
})
