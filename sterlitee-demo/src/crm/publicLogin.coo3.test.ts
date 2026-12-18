import { beforeEach, describe, expect, it, vi } from 'vitest'

// C4: the support contact is published to the public login document.
const store = vi.hoisted(() => ({ setDoc: vi.fn(), doc: vi.fn() }))
vi.mock('firebase/firestore', async original => ({ ...(await original<object>()), setDoc: store.setDoc, doc: store.doc }))
vi.mock('../firebase', () => ({ db: {} }))
vi.mock('../auth/sharedStore', () => ({ withTimeout: (work: Promise<unknown>) => work }))

const { publishSupportContact } = await import('./publicLogin')

describe('C4 publishSupportContact', () => {
  beforeEach(() => {
    store.setDoc.mockReset()
    store.doc.mockImplementation((_db: unknown, ...path: string[]) => ({ path: path.join('/') }))
  })

  it('writes only the two support fields to shared_public/login with merge', async () => {
    store.setDoc.mockResolvedValue(undefined)
    expect(await publishSupportContact('help@sterlitee.com', '+91 1')).toBe(true)
    const [ref, data, options] = store.setDoc.mock.calls[0]
    expect(ref).toEqual({ path: 'shared_public/login' })
    expect(data).toEqual({ supportEmail: 'help@sterlitee.com', supportPhone: '+91 1' })
    expect(options).toEqual({ merge: true })
  })

  it('a rejected write returns false instead of throwing', async () => {
    store.setDoc.mockImplementation(async () => { throw new Error('permission-denied') })
    expect(await publishSupportContact('', '')).toBe(false)
  })
})
