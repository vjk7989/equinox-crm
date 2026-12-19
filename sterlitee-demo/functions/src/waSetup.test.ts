import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('firebase-functions/v2/https', () => ({
  onCall: (handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))

const { runWaSetup } = await import('./waSetup')

const docs = new Map<string, Record<string, unknown>>()
const db = {
  doc: (path: string) => ({
    get: async () => ({ data: () => docs.get(path) }),
    set: async (data: Record<string, unknown>, options?: { merge?: boolean }) => { docs.set(path, options?.merge ? { ...docs.get(path), ...data } : data) },
  }),
} as never

beforeEach(() => docs.clear())

describe('waSetup', () => {
  it('reports whether a verify token exists, never its value', async () => {
    expect(await runWaSetup(db, { action: 'status' })).toEqual({ verifyTokenSet: false })
    docs.set('integrations/whatsapp', { verifyToken: 'abc' })
    expect(await runWaSetup(db, { action: 'status' })).toEqual({ verifyTokenSet: true })
  })

  it('generates 32 hex characters, stores them and keeps other fields', async () => {
    docs.set('integrations/whatsapp', { other: 1 })
    const { verifyToken } = await runWaSetup(db, { action: 'generateVerifyToken' })
    expect(verifyToken).toMatch(/^[0-9a-f]{32}$/)
    expect(docs.get('integrations/whatsapp')).toEqual({ other: 1, verifyToken })
  })

  it('makes a new token each time', async () => {
    const first = await runWaSetup(db, { action: 'generateVerifyToken' })
    const second = await runWaSetup(db, { action: 'generateVerifyToken' })
    expect(second.verifyToken).not.toBe(first.verifyToken)
  })

  it('rejects an unknown action', async () => {
    await expect(runWaSetup(db, { action: 'nope' })).rejects.toMatchObject({ code: 'invalid-argument' })
  })
})
