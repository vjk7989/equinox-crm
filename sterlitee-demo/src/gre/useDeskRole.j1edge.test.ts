import { beforeEach, describe, expect, it, vi } from 'vitest'

// J1.2 edges: useDeskRole decides desk vs staff from allowlist/{email}.role and the token provider.
const state = vi.hoisted(() => ({
  value: null as unknown,
  setter: vi.fn(),
  effects: [] as Array<() => void | (() => void)>,
  allowlist: {} as Record<string, unknown>,
  readError: null as Error | null,
  provider: 'custom' as string | null,
  noUser: false,
  readPaths: [] as string[],
}))
vi.mock('react', () => ({
  useState: () => [state.value, state.setter],
  useEffect: (effect: () => void | (() => void)) => { state.effects.push(effect) },
}))
vi.mock('../firebase', () => ({
  db: {},
  auth: { get currentUser() { return state.noUser ? null : { getIdTokenResult: async () => ({ signInProvider: state.provider }) } } },
}))
vi.mock('firebase/firestore', () => ({
  doc: (_db: unknown, collection: string, id: string) => `${collection}/${id}`,
  getDoc: async (path: string) => {
    state.readPaths.push(path)
    if (state.readError) throw state.readError
    const id = path.split('/')[1]
    return { data: () => state.allowlist[id] as Record<string, unknown> | undefined }
  },
}))

const { useDeskRole, DESK_REFUSED } = await import('./useDeskRole')

const resolve = async (email: string) => {
  state.effects = []
  state.setter.mockClear()
  useDeskRole(email)
  for (const effect of state.effects) effect()
  await vi.waitFor(() => expect(state.setter).toHaveBeenCalled())
  const calls = state.setter.mock.calls
  return calls[calls.length - 1][0] as { email: string; role: string }
}

beforeEach(() => {
  state.value = null
  state.allowlist = { 'desk@x.com': { role: 'gre-desk' }, 'exec@x.com': { role: 'executive' }, 'boss@x.com': { role: 'admin' } }
  state.readError = null
  state.provider = 'custom'
  state.noUser = false
  state.readPaths = []
})

describe('useDeskRole', () => {
  it('a gre-desk role is the desk only with the signInWithUsername custom token; an email/password session is refused', async () => {
    expect(await resolve('desk@x.com')).toEqual({ email: 'desk@x.com', role: 'desk' })
    state.provider = 'password'
    expect((await resolve('desk@x.com')).role).toBe('refused')
  })
  it('a gre-desk role signed in with Google (or no provider) is refused', async () => {
    for (const provider of ['google.com', 'anonymous', null]) {
      state.provider = provider
      expect((await resolve('desk@x.com')).role).toBe('refused')
    }
    state.noUser = true
    expect((await resolve('desk@x.com')).role).toBe('refused')
  })
  it('every other role is staff, with any provider', async () => {
    state.provider = 'google.com'
    for (const email of ['exec@x.com', 'boss@x.com']) expect((await resolve(email)).role).toBe('staff')
    state.allowlist['norole@x.com'] = {}
    expect((await resolve('norole@x.com')).role).toBe('staff')
    expect((await resolve('missing@x.com')).role).toBe('staff')
  })
  it('reads the caller’s own allowlist doc only', async () => {
    await resolve('desk@x.com')
    expect(state.readPaths).toEqual(['allowlist/desk@x.com'])
  })
  it('a role close to gre-desk is not the desk', async () => {
    for (const role of ['GRE-DESK', 'gre-desk ', 'gre_desk']) {
      state.allowlist['near@x.com'] = { role }
      expect((await resolve('near@x.com')).role).toBe('staff')
    }
  })
  it('is loading until the read finishes, and ignores a result for a previous email', () => {
    state.value = null
    expect(useDeskRole('desk@x.com')).toBe('loading')
    state.value = { email: 'old@x.com', role: 'desk' }
    expect(useDeskRole('desk@x.com')).toBe('loading')
    state.value = { email: 'desk@x.com', role: 'desk' }
    expect(useDeskRole('desk@x.com')).toBe('desk')
  })
  it('does not set state after unmount', async () => {
    state.effects = []
    state.setter.mockClear()
    useDeskRole('desk@x.com')
    const cleanup = state.effects[0]()
    if (typeof cleanup === 'function') cleanup()
    await new Promise(done => setTimeout(done, 10))
    expect(state.setter).not.toHaveBeenCalled()
  })
  it('the refusal message is the plan copy', () => {
    expect(DESK_REFUSED).toBe('GRE desk accounts sign in with username and password.')
  })
  it('a failed allowlist read is an error (Retry / Sign out), never staff', async () => {
    state.readError = new Error('offline')
    expect((await resolve('desk@x.com')).role).toBe('error')
    state.readError = null
    expect((await resolve('desk@x.com')).role).toBe('desk')
  })
})
