import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ doc: vi.fn(), setDoc: vi.fn(), deleteDoc: vi.fn() }))
vi.mock('../firebase', () => ({ db: {} }))

const { ADMIN_EMAIL, EMAIL_DOMAIN, EMPTY_DATA, buildDirectory } = await import('./directory')
const roles = await import('./roles')

const SRC = fileURLToPath(new URL('..', import.meta.url))

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.(?:tsx?|css|html)$/.test(name) && !name.endsWith('.test.ts') ? [path] : []
  })
}

const containing = (needle: string) => sources(SRC).filter(path => readFileSync(path, 'utf8').includes(needle)).map(path => relative(SRC, path))

describe('demo password sign-in removed (B4/B5)', () => {
  it.each(['Sterlitee@123', 'admin@sterlitee.in', 'sterlitee.session'])('no source file contains %s', needle => {
    expect(containing(needle)).toEqual([])
  })

  it('roles.ts no longer exports PASSWORD', () => {
    expect('PASSWORD' in roles).toBe(false)
  })

  it('Login offers "Username or email" + password sign-in and Google', () => {
    const login = readFileSync(join(SRC, 'auth', 'Login.tsx'), 'utf8')
    expect(login).toContain('Username or email')
    expect(login).toMatch(/type=["']password["']/)
    expect(login).toContain('Sign in with Google')
  })

  // Passwords are per-user and admin-issued (ADR-006); none may be baked into the bundle.
  it('Login has no hard-coded or shared password', () => {
    const login = readFileSync(join(SRC, 'auth', 'Login.tsx'), 'utf8')
    expect(login).not.toMatch(/\bPASSWORD\s*=/)
    expect(login).not.toMatch(/const \[\w*password\w*, \w+\] = useState\(\s*['"][^'"]+['"]/i)
    expect(login).not.toMatch(/(?:value|defaultValue)=["'][^"']+["'][^>]*type=["']password["']|type=["']password["'][^>]*(?:value|defaultValue)=["'][^"']+["']/)
    expect(login).not.toMatch(/import\s*\{[^}]*\bPASSWORD\b/)
  })

  it('main.tsx gates the app with useGoogleAuth', () => {
    expect(readFileSync(join(SRC, 'main.tsx'), 'utf8')).toContain('useGoogleAuth')
  })
})

describe('admin identity (B2/B5)', () => {
  it('ADMIN_EMAIL is info@sterlitee.com and EMAIL_DOMAIN is sterlitee.com', () => {
    expect(ADMIN_EMAIL).toBe('info@sterlitee.com')
    expect(EMAIL_DOMAIN).toBe('sterlitee.com')
  })

  it('an empty directory has exactly the built-in Admin user', () => {
    expect(buildDirectory(EMPTY_DATA).users.map(user => [user.name, user.email, user.roleId, user.builtIn])).toEqual([['Admin', 'info@sterlitee.com', 'admin', true]])
  })

  it('AccessModals no longer exists or no longer mentions a password', () => {
    const path = join(SRC, 'pages', 'AccessModals.tsx')
    if (existsSync(path)) expect(readFileSync(path, 'utf8')).not.toContain('PASSWORD')
  })
})
