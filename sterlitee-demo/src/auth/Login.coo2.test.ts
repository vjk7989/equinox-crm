import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// B12 edge cases. No DOM renderer is installed: react hooks are replaced with a per-component state table
// and the element tree is expanded by calling function components directly.
type Element = { type: unknown; props: Record<string, unknown> }
const h = vi.hoisted(() => ({ tables: {} as Record<string, unknown[]>, scope: '', index: 0, effects: [] as Array<() => unknown> }))
vi.mock('react', () => ({
  useState: (initial: unknown) => {
    const table = (h.tables[h.scope] ??= [])
    const slot = h.index++
    if (!(slot in table)) table[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
    return [table[slot], (next: unknown) => { table[slot] = typeof next === 'function' ? (next as (value: unknown) => unknown)(table[slot]) : next }]
  },
  useEffect: (effect: () => unknown) => { h.effects.push(effect) },
  useCallback: (callback: unknown) => callback,
  useRef: (initial: unknown) => ({ current: initial }),
}))
const store = vi.hoisted(() => ({ getDoc: vi.fn(), doc: vi.fn((_db: unknown, ...path: string[]) => ({ path: path.join('/') })) }))
vi.mock('firebase/firestore', () => store)
const authMocks = vi.hoisted(() => ({ sendPasswordResetEmail: vi.fn() }))
vi.mock('firebase/auth', () => authMocks)
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ auth: { name: 'auth' }, db: {}, functions: {}, googleProvider: {} }))

const { Login } = await import('./Login')

const expand = (node: unknown): unknown => {
  if (Array.isArray(node)) return node.map(expand)
  if (!node || typeof node !== 'object' || !('props' in node)) return node
  const element = node as Element
  if (typeof element.type === 'function') {
    h.scope = (element.type as { name: string }).name
    h.index = 0
    return expand((element.type as (props: unknown) => unknown)(element.props))
  }
  return { ...element, props: { ...element.props, children: expand(element.props.children) } }
}
const all = (node: unknown, out: Element[] = []): Element[] => {
  if (Array.isArray(node)) node.forEach(child => all(child, out))
  else if (node && typeof node === 'object' && 'props' in node) { out.push(node as Element); all((node as Element).props.children, out) }
  return out
}
const text = (node: unknown): string => {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  if (node && typeof node === 'object' && 'props' in node) return text((node as Element).props.children)
  return ''
}
const props = { error: '', onSignIn: vi.fn(), onSignInWithLogin: vi.fn(async () => undefined) }
const render = (overrides: Partial<typeof props> = {}) => { h.effects = []; return expand({ type: Login, props: { ...props, ...overrides } }) }
const find = (tree: unknown, test: (element: Element) => boolean) => all(tree).find(test)
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const runEffects = async () => { for (const effect of h.effects.splice(0)) effect(); await flush() }
const eye = (tree: unknown) => find(tree, element => element.type === 'button' && 'aria-pressed' in element.props)!
const typeLogin = (value: string) => (find(render(), element => element.type === 'input' && element.props.autoComplete === 'username')!.props.onChange as (event: unknown) => void)({ target: { value } })
const forgot = async () => {
  const button = find(render(), element => element.type === 'button' && text(element) === 'Forgot password?')!
  await (button.props.onClick as () => void)()
  await flush()
  return text(find(render(), element => element.props.role === 'status'))
}

beforeEach(() => {
  h.tables = {}
  vi.clearAllMocks()
  store.getDoc.mockResolvedValue({ data: () => undefined })
})

describe('copy', () => {
  it('no "Sales CRM" or "Now booking" anywhere in the rendered page or the source', () => {
    const page = text(render())
    expect(page).not.toMatch(/Sales CRM|Now booking/i)
    expect(page).toMatch(/Welcome to Sterlitee CRM/)
    expect(readFileSync(new URL('./Login.tsx', import.meta.url), 'utf8')).not.toMatch(/Sales CRM|Now booking/i)
  })
})

describe('password eye toggle', () => {
  it('starts hidden with aria-pressed=false and toggles to visible with aria-pressed=true, and back', () => {
    let tree = render()
    expect(find(tree, element => element.type === 'input' && element.props.autoComplete === 'current-password')!.props.type).toBe('password')
    expect(eye(tree).props).toMatchObject({ 'aria-pressed': false, 'aria-label': 'Show password', type: 'button' })
    ;(eye(tree).props.onClick as () => void)()
    tree = render()
    expect(find(tree, element => element.type === 'input' && element.props.autoComplete === 'current-password')!.props.type).toBe('text')
    expect(eye(tree).props).toMatchObject({ 'aria-pressed': true, 'aria-label': 'Hide password' })
    ;(eye(tree).props.onClick as () => void)()
    expect(eye(render()).props['aria-pressed']).toBe(false)
  })
})

describe('forgot password', () => {
  it('empty or whitespace login -> prompt, nothing sent', async () => {
    expect(await forgot()).toBe('Enter your username or email first.')
    typeLogin('   ')
    expect(await forgot()).toBe('Enter your username or email first.')
    expect(authMocks.sendPasswordResetEmail).not.toHaveBeenCalled()
  })
  it('username -> ask your admin, nothing sent', async () => {
    typeLogin('ravi.k')
    expect(await forgot()).toBe('Ask your admin to reset your password.')
    expect(authMocks.sendPasswordResetEmail).not.toHaveBeenCalled()
  })
  it('email -> neutral message, reset sent to the trimmed address', async () => {
    authMocks.sendPasswordResetEmail.mockResolvedValueOnce(undefined)
    typeLogin('  Asha@Sterlitee.com ')
    expect(await forgot()).toBe('If an account exists for that email, a password reset link has been sent.')
    expect(authMocks.sendPasswordResetEmail).toHaveBeenCalledWith({ name: 'auth' }, 'Asha@Sterlitee.com')
  })
  it('user-not-found and other errors show the same neutral message', async () => {
    for (const code of ['auth/user-not-found', 'auth/too-many-requests', 'auth/network-request-failed']) {
      authMocks.sendPasswordResetEmail.mockRejectedValueOnce({ code })
      typeLogin('nobody@x.com')
      expect(await forgot()).toBe('If an account exists for that email, a password reset link has been sent.')
    }
  })
  it('a malformed email (no dot, spaces, two @) is treated as a username', async () => {
    for (const value of ['ravi@local', 'ra vi@x.com', 'a@@x.com']) {
      typeLogin(value)
      expect(await forgot(), value).toBe('Ask your admin to reset your password.')
    }
    expect(authMocks.sendPasswordResetEmail).not.toHaveBeenCalled()
  })
})

describe('footer from shared_public/login', () => {
  const footer = (tree: unknown) => text(find(tree, element => element.type === 'p' && text(element).startsWith('Need help?')))
  it('shows the fallback contact before the document loads', () => {
    expect(footer(render())).toContain('info@sterlitee.com')
  })
  it('reads shared_public/login and uses its contact', async () => {
    store.getDoc.mockResolvedValueOnce({ data: () => ({ supportEmail: 'help@sterlitee.com', supportPhone: '+91 1' }) })
    render()
    await runEffects()
    expect(store.doc).toHaveBeenCalledWith({}, 'shared_public', 'login')
    const shown = footer(render())
    expect(shown).toContain('help@sterlitee.com')
    expect(shown).toContain('+91 1')
  })
  it('empty or non-string fields fall back field by field', async () => {
    store.getDoc.mockResolvedValueOnce({ data: () => ({ supportEmail: '', supportPhone: 99 }) })
    render()
    await runEffects()
    const shown = footer(render())
    expect(shown).toContain('info@sterlitee.com')
    expect(shown).toContain('+91 90080 32626')
  })
  it('a missing document or a read error keeps the fallback', async () => {
    store.getDoc.mockRejectedValueOnce(new Error('permission-denied'))
    render()
    await runEffects()
    expect(footer(render())).toContain('info@sterlitee.com')
  })
})

describe('sign in', () => {
  it('the button is re-enabled after a failed sign-in (rejection)', async () => {
    const onSignInWithLogin = vi.fn(async () => { throw new Error('auth/wrong-password') })
    const swallow = () => undefined
    process.on('unhandledRejection', swallow)
    const form = find(render({ onSignInWithLogin }), element => element.type === 'form')!
    ;(form.props.onSubmit as (event: unknown) => void)({ preventDefault: () => undefined })
    await flush()
    await flush()
    process.off('unhandledRejection', swallow)
    const button = find(render({ onSignInWithLogin }), element => element.type === 'button' && element.props.type === 'submit')!
    expect(button.props.disabled).toBe(false)
  })
  it('shows a message when sign-in resolves but the page is still here after the wait', async () => {
    vi.useFakeTimers()
    try {
      const form = find(render(), element => element.type === 'form')!
      ;(form.props.onSubmit as (event: unknown) => void)({ preventDefault: () => undefined })
      await vi.advanceTimersByTimeAsync(11000)
      expect(text(render())).toMatch(/Sign-in did not complete/)
    } finally { vi.useRealTimers() }
  })
})
