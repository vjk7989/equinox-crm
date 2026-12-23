import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ROLES, canView, type Role } from './auth/roles'

// No DOM test library in this repo, so App.tsx (Firebase-bound) is checked at source level.
const APP = readFileSync(fileURLToPath(new URL('./App.tsx', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

const effectsOn = (dependency: string) =>
  [...APP.matchAll(/useEffect\(\(\) => \{([\s\S]*?)\}, \[([^\]]*)\]\)/g)].filter(match => match[2].trim() === dependency).map(match => match[1])

const wsBlockStart = APP.indexOf('ref={wsRef}')
const wsBlock = APP.slice(wsBlockStart, APP.indexOf('<nav', wsBlockStart))
const wsMenu = wsBlock.slice(wsBlock.indexOf('role="menu"'))
const menuItems = [...wsMenu.matchAll(/<button[^>]*role="menuitem"[^>]*onClick=\{([^\n]*?)\}><span>([^<]+)<\/span>/g)].map(match => ({ onClick: match[1], label: match[2] }))
const item = (label: string) => menuItems.find(entry => entry.label === label)

describe('A5 navigation closes mobile menus', () => {
  it('hash is read from the hashchange event (covers back/forward and programmatic location.hash)', () => {
    expect(APP).toMatch(/addEventListener\('hashchange'/)
    expect(APP).toMatch(/const go = \(page: string\) => \{ location\.hash = /)
  })

  it('an effect keyed only on hash closes the More menu and the workspace menu', () => {
    const bodies = effectsOn('hash')
    expect(bodies.some(body => /setNavOpen\(false\)/.test(body) && /setWsOpen\(false\)/.test(body))).toBe(true)
  })

  it('the closing effect is unconditional (no early return / guard)', () => {
    const body = effectsOn('hash').find(text => /setNavOpen\(false\)/.test(text)) ?? ''
    expect(body).not.toMatch(/\bif\b|return/)
  })

  it('the hash value used by the effect is the useHash state, not a stale snapshot', () => {
    expect(APP).toMatch(/const hash = useHash\(\)/)
  })
})

describe('A7 workspace control', () => {
  it('is a <button type="button"> with aria-haspopup="menu" and aria-expanded bound to wsOpen', () => {
    const button = wsBlock.split('\n').find(line => line.includes('className="ws"')) ?? ''
    expect(button).toContain('type="button"')
    expect(button).toContain('aria-haspopup="menu"')
    expect(button).toMatch(/aria-expanded=\{wsOpen\}/)
    expect(button).toMatch(/onClick=\{\(\) => setWsOpen\(o => !o\)\}/)
  })

  it('no longer renders the workspace header as a plain div', () => {
    expect(APP).not.toMatch(/<div className="ws">/)
  })

  it('menu is only rendered while open and has role=menu', () => {
    expect(wsBlock).toMatch(/\{wsOpen && <div[^>]*role="menu"/)
  })

  it('has exactly My profile, Settings, Sign out in that order', () => {
    expect(menuItems.map(entry => entry.label)).toEqual(['My profile', 'Settings', 'Sign out'])
  })

  it('My profile navigates to my-hr and closes the menu', () => {
    expect(item('My profile')?.onClick).toMatch(/setWsOpen\(false\)/)
    expect(item('My profile')?.onClick).toMatch(/go\('my-hr'\)/)
  })

  it('Settings is gated by canView(role, \'settings\') and navigates to settings', () => {
    expect(wsMenu).toMatch(/\{canView\(role, 'settings'\) && <button[^>]*role="menuitem"[^\n]*go\('settings'\)[^\n]*<span>Settings<\/span>/)
    expect(item('Settings')?.onClick).toMatch(/setWsOpen\(false\)/)
  })

  it('Sign out calls the shared signOut handler (logs the event and calls onSignOut)', () => {
    // R10: the button first asks about unsent site entries; that check then calls the shared handler.
    expect(item('Sign out')?.onClick).toMatch(/setWsOpen\(false\);\s*setLeaving\(true\)/)
    expect(APP).toMatch(/\{leaving && <SignOutCheck email=\{email\} onSignOut=\{signOut\}/)
    const handler = APP.match(/const signOut = \(\) => \{([\s\S]*?)\n  \}/)?.[1] ?? ''
    expect(handler).toMatch(/onSignOut\(\)/)
    expect(handler).toMatch(/logEvent\('logout'/)
  })

  it('My profile and Sign out are not gated by any role check', () => {
    const before = (label: string) => wsMenu.slice(0, wsMenu.indexOf(`<span>${label}</span>`)).split('\n').pop() ?? ''
    expect(before('My profile')).not.toMatch(/&&\s*<button[^>]*$/)
    expect(before('Sign out')).not.toMatch(/&&\s*<button[^>]*$/)
  })

  it('Escape and outside mousedown close the menu; listeners only while open and are removed', () => {
    const body = effectsOn('wsOpen')[0] ?? ''
    expect(body).toMatch(/if \(!wsOpen\) return/)
    expect(body).toMatch(/event\.key === 'Escape'\) setWsOpen\(false\)/)
    expect(body).toMatch(/!wsRef\.current\?\.contains\(event\.target as Node\)\) setWsOpen\(false\)/)
    expect(body).toMatch(/addEventListener\('keydown', onKey\)/)
    expect(body).toMatch(/addEventListener\('mousedown', onDown\)/)
    expect(body).toMatch(/removeEventListener\('keydown', onKey\)/)
    expect(body).toMatch(/removeEventListener\('mousedown', onDown\)/)
  })

  it('outside-click ref wraps both the trigger and the menu (inside clicks do not close it)', () => {
    expect(wsBlock).toMatch(/className="ws"/)
    expect(wsBlock).toMatch(/role="menu"/)
  })
})

describe('A7 Settings visibility per role', () => {
  const role = (id: string) => ROLES.find(item => item.id === id) as Role
  it('admin sees Settings; other built-in roles do not', () => {
    expect(canView(role('admin'), 'settings')).toBe(true)
    expect(ROLES.filter(item => item.id !== 'admin' && canView(item, 'settings')).map(item => item.id)).toEqual([])
  })
  it('every role can open My profile (my-hr)', () => {
    for (const item of ROLES) expect(canView(item, 'my-hr')).toBe(true)
  })
})
