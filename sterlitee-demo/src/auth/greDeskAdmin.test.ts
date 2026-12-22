import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { ROLES, canView } from './roles'

const role = (id: string) => ROLES.find(item => item.id === id)!

describe('GRE Desk for Admin', () => {
  it('admin and the desk role view gre-desk; every other built-in role is denied', () => {
    expect(canView(role('admin'), 'gre-desk')).toBe(true)
    expect(canView(role('gre-desk'), 'gre-desk')).toBe(true)
    for (const id of ['manager', 'executive', 'accounts', 'hr']) expect([id, canView(role(id), 'gre-desk')]).toEqual([id, false])
  })
  it('the desk role is unchanged: it sees only the desk', () => {
    expect(role('gre-desk').view).toEqual(['gre-desk'])
    expect(role('gre-desk').create).toEqual(['gre-desk'])
  })
  it('the Workspace menu lists GRE Desk after Site Visits, filtered by canView, and admin gets a way back', () => {
    const app = readFileSync('src/App.tsx', 'utf8')
    expect(app).toMatch(/id: 'visits', label: 'Site Visits'[^\r\n]*\r?\n\s*\{ id: 'gre-desk', label: 'GRE Desk'/)
    expect(app).toContain("'visits', 'gre-desk'")
    expect(app).toContain("role.id === 'admin') return <Suspense fallback={null}><GreDeskApp onSignOut={signOut} onExit=")
    const desk = readFileSync('src/gre/GreDeskApp.tsx', 'utf8')
    expect(desk).toContain('Back to CRM')
    expect(desk).toMatch(/if \(onExit\) onExit\(\)\s+else onSignOut\(\)/)
  })
})
