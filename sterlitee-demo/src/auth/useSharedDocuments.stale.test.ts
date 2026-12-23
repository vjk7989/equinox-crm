import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ known: true, outdated: false, saved: [] as string[], shown: [] as unknown[] }))
// update() needs no effects or renders, so plain stand-ins for the hooks are enough.
vi.mock('react', async original => ({
  ...(await original<object>()),
  useState: (initial: unknown) => [typeof initial === 'function' ? (initial as () => unknown)() : initial, (next: unknown) => { state.shown.push(next) }],
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: () => {},
}))
vi.mock('../release', () => ({ STALE_SAVE: 'stale', releaseKnown: () => state.known, runningRelease: () => '', settingsRead: { current: false }, settingsSavable: () => true, isOutdated: async () => state.outdated }))
vi.mock('../firebase', () => ({ db: {}, auth: { currentUser: null }, storage: {}, functions: {} }))
vi.mock('./activityLog', () => ({ flushQueuedEvents: () => Promise.resolve(), logEvent: () => undefined, logAudit: () => undefined }))
vi.mock('./sharedStore', () => ({
  loadAll: (ids: readonly string[]) => Promise.resolve({ ok: true, docs: Object.fromEntries(ids.map(id => [id, { ok: true, doc: {}, version: '1' }])) }),
  saveDocument: (id: string) => { state.saved.push(id); return Promise.resolve('saved') },
  withTimeout: (work: Promise<unknown>) => work,
  getLastSyncError: () => '',
}))

import { useSharedDocuments } from './useSharedDocuments'

const save = async (id: 'crm_settings' | 'appearance') => {
  state.saved = []
  state.shown = []
  const mutation = vi.fn(<T,>(doc: T) => doc)
  await useSharedDocuments().update(id, mutation)
  return mutation
}

afterEach(() => { state.known = true; state.outdated = false })

describe('saving from an old tab', () => {
  it('refuses CRM settings before anything changes', async () => {
    state.outdated = true
    const mutation = await save('crm_settings')
    expect(mutation).not.toHaveBeenCalled()
    expect(state.saved).toEqual([])
    expect(state.shown).toContain('stale')
  })
  it('saves as before when the tab is current or the check says nothing', async () => {
    await save('crm_settings')
    expect(state.saved).toEqual(['crm_settings'])
    expect(state.shown).not.toContain('stale')
  })
  it('leaves other documents alone', async () => {
    state.outdated = true
    await save('appearance')
    expect(state.saved).toEqual(['appearance'])
  })
})
