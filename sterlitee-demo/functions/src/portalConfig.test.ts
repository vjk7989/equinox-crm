import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authed, createFake } from './phase4/testKit'

const fake = vi.hoisted(() => ({ current: null as null | ReturnType<typeof import('./phase4/testKit').createFake> }))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.current!.db }))
vi.mock('firebase-admin/storage', () => ({ getStorage: () => ({ bucket: () => fake.current!.bucket }) }))
vi.mock('firebase-functions/v2/https', async () => (await import('./phase4/testKit')).httpsMock())
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (_path: string, handler: unknown) => handler }))
const mod = await import('./portalConfig')
const { DEFAULT_LISTS } = await import('./crm/listsLib')

const doc = () => fake.current!.docs.get('portal_config/public') as { serviceCategories: { id: string; label: string }[]; updatedAt: string } | undefined
const refresh = (email: string) => (mod.portalConfigRefresh as unknown as (r: unknown) => Promise<Record<string, unknown>>)({ data: {}, auth: authed(email) })
const sync = () => (mod.portalConfigSync as unknown as () => Promise<void>)()

beforeEach(() => {
  fake.current = createFake()
  fake.current.docs.set('allowlist/adm@x.com', { role: 'admin' })
  fake.current.docs.set('allowlist/exe@x.com', { role: 'executive' })
})

describe('portal config', () => {
  it('publishes only id and label of active categories, never SLA or escalation', async () => {
    await sync()
    expect(doc()!.serviceCategories).toEqual(DEFAULT_LISTS.serviceCategories.map(item => ({ id: item.id, label: item.label })))
    expect(JSON.stringify(doc())).not.toMatch(/slaHours|escalateTo|kind/)
  })

  it('follows the admin: edited labels, new and hidden categories', async () => {
    fake.current!.docs.set('shared_documents/crm_settings', { doc: { lists: { serviceCategories: [
      { id: 'Plumbing', label: 'Plumbing and taps', active: true, slaHours: 5, kind: 'complaint', escalateTo: 'a@x.com' },
      { id: 'Electrical', label: 'Electrical', active: false, slaHours: 5, kind: 'complaint', escalateTo: '' },
      { id: 'c-garden1', label: 'Garden', active: true, slaHours: 24, kind: 'complaint', escalateTo: '' },
    ] } } })
    await sync()
    const ids = doc()!.serviceCategories
    expect(ids).toContainEqual({ id: 'Plumbing', label: 'Plumbing and taps' })
    expect(ids).toContainEqual({ id: 'c-garden1', label: 'Garden' })
    expect(ids.some(item => item.id === 'Electrical')).toBe(false)
  })

  it('is idempotent: an unchanged config is not rewritten', async () => {
    expect(await mod.writePortalConfig(fake.current!.db as never)).toEqual({ changed: true })
    const first = doc()!.updatedAt
    await new Promise(resolve => setTimeout(resolve, 5))
    expect(await mod.writePortalConfig(fake.current!.db as never)).toEqual({ changed: false })
    expect(doc()!.updatedAt).toBe(first)
  })

  it('the refresh callable is admin only and rewrites on demand', async () => {
    await expect(refresh('exe@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(refresh('nobody@x.com')).rejects.toMatchObject({ code: 'permission-denied' })
    expect(await refresh('adm@x.com')).toEqual({ changed: true })
    fake.current!.docs.delete('portal_config/public')
    expect(await refresh('adm@x.com')).toEqual({ changed: true })
    expect(doc()).toBeDefined()
  })
})
