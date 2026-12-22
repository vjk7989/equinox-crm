import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// J0.2 edges: requireActor keeps gre-desk out of every callable that does not opt in, and admits it only with a custom token.
vi.mock('firebase-functions/v2/https', () => {
  class HttpsError extends Error { constructor(public code: string, message: string) { super(message) } }
  return { HttpsError, onCall: (handler: unknown) => handler }
})

const { requireActor, requireHr } = await import('./auth')
const { BUILT_IN_ROLE_IDS } = await import('../lib')

const allow: Record<string, Record<string, unknown>> = {
  'desk@x.com': { role: 'gre-desk' },
  'exec@x.com': { role: 'executive' },
  'boss@x.com': { role: 'admin' },
  'hr@x.com': { role: 'hr' },
  'odd@x.com': { role: 42 },
}
const db = { doc: (path: string) => ({ get: async () => { const key = path.replace('allowlist/', ''); return { exists: key in allow, data: () => allow[key] } } }) } as never
const req = (email: string, provider?: string, verified = true) => ({ auth: { token: { email, email_verified: verified, ...(provider === undefined ? {} : { firebase: { sign_in_provider: provider } }) } }, data: {} }) as never

describe('requireActor without allowDesk', () => {
  it('refuses gre-desk with permission-denied and the plan message, whatever the provider', async () => {
    for (const provider of ['custom', 'google.com', 'password', undefined]) {
      await expect(requireActor(db, req('desk@x.com', provider))).rejects.toMatchObject({ code: 'permission-denied', message: 'GRE desk accounts can only use the desk' })
      await expect(requireActor(db, req('desk@x.com', provider), {})).rejects.toMatchObject({ code: 'permission-denied' })
      await expect(requireActor(db, req('desk@x.com', provider), { allowDesk: false })).rejects.toMatchObject({ code: 'permission-denied' })
    }
  })
  it('a mixed-case desk email is still recognised as the desk', async () => {
    await expect(requireActor(db, req(' DESK@x.com ', 'custom'))).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('leaves staff unchanged, including Google sign-in', async () => {
    await expect(requireActor(db, req('exec@x.com', 'google.com'))).resolves.toEqual({ email: 'exec@x.com', isAdmin: false, isHr: false, role: 'executive' })
    await expect(requireActor(db, req('boss@x.com', 'google.com'))).resolves.toEqual({ email: 'boss@x.com', isAdmin: true, isHr: true, role: 'admin' })
    await expect(requireActor(db, req('hr@x.com'))).resolves.toMatchObject({ isHr: true, isAdmin: false })
    await expect(requireActor(db, req('info@sterlitee.com', 'google.com'))).resolves.toMatchObject({ isAdmin: true, role: 'admin' })
  })
  it('a non-string role is treated as no role, not as the desk', async () => {
    await expect(requireActor(db, req('odd@x.com'))).resolves.toMatchObject({ role: '', isAdmin: false })
  })
  it('still refuses the unverified and the uninvited', async () => {
    await expect(requireActor(db, req('desk@x.com', 'custom', false), { allowDesk: true })).rejects.toMatchObject({ code: 'unauthenticated' })
    await expect(requireActor(db, req('nobody@x.com', 'custom'), { allowDesk: true })).rejects.toMatchObject({ code: 'permission-denied' })
  })
})

describe('requireActor with allowDesk', () => {
  it('admits the desk only with a custom token', async () => {
    await expect(requireActor(db, req('desk@x.com', 'custom'), { allowDesk: true })).resolves.toEqual({ email: 'desk@x.com', isAdmin: false, isHr: false, role: 'gre-desk' })
    for (const provider of ['google.com', 'password', 'anonymous', '', undefined])
      await expect(requireActor(db, req('desk@x.com', provider), { allowDesk: true })).rejects.toMatchObject({ code: 'permission-denied' })
  })
  it('does not change other roles (allowDesk is not a staff check)', async () => {
    await expect(requireActor(db, req('exec@x.com', 'google.com'), { allowDesk: true })).resolves.toMatchObject({ role: 'executive' })
  })
  it('the desk is never HR', async () => {
    const actor = await requireActor(db, req('desk@x.com', 'custom'), { allowDesk: true })
    expect(() => requireHr(actor)).toThrow()
  })
})

describe('other callables refuse gre-desk', () => {
  const root = join(__dirname, '..')
  const files = (dir: string): string[] => readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    return statSync(path).isDirectory() ? files(path) : name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : []
  })
  const sources = files(root).map(path => ({ path: path.slice(root.length + 1).replace(/\\/g, '/'), text: readFileSync(path, 'utf8') }))

  it('only the desk modules opt in with allowDesk', () => {
    const optedIn = sources.filter(file => /allowDesk\s*:\s*true/.test(file.text)).map(file => file.path).sort()
    expect(optedIn).toEqual(['greDesk.ts', 'security/sessions.ts'])
  })
  it('every desk-reaching module goes through requireDesk', () => {
    const viaDesk = sources.filter(file => /\brequireDesk\(/.test(file.text)).map(file => file.path).sort()
    for (const path of viaDesk) expect(['greDesk.ts', 'greSubmit.ts']).toContain(path)
  })
  it('every other requireActor caller passes no options', () => {
    for (const file of sources.filter(item => item.path !== 'hr/auth.ts' && item.path !== 'greDesk.ts' && item.path !== 'security/sessions.ts'))
      for (const match of file.text.matchAll(/requireActor\(([^)]*)\)/g)) expect(match[1].split(',').length, `${file.path}: ${match[0]}`).toBe(2)
  })
  it('click-to-call keeps its own whitelist, which has no desk role', () => {
    const mcube = sources.find(file => file.path === 'mcubeCall.ts')!.text
    const callers = /const CALLERS = (\[[^\]]*\])/.exec(mcube)?.[1] ?? ''
    expect(callers).not.toContain('gre-desk')
    expect(callers).toContain('executive')
  })
  it('the admin callables in index.ts require role admin exactly', () => {
    const index = sources.find(file => file.path === 'index.ts')!.text
    expect(index).toMatch(/import \{ assertAdmin \} from '\.\/hr\/auth'/)
    expect(sources.find(file => file.path === 'hr/auth.ts')!.text).toMatch(/entry\.data\(\)\?\.role !== 'admin'/)
  })
  it('adminCreateUser accepts gre-desk as a built-in role', () => {
    expect(BUILT_IN_ROLE_IDS).toContain('gre-desk')
    expect(BUILT_IN_ROLE_IDS).toEqual(expect.arrayContaining(['admin', 'manager', 'executive', 'accounts', 'hr']))
  })
})
