import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: vi.fn(), getDocs: vi.fn(() => new Promise(() => undefined)), limit: vi.fn(), orderBy: vi.fn(), query: vi.fn(), where: vi.fn() }))
vi.mock('../firebase', () => ({ db: {} }))

const { CallLogs } = await import('./CallLogs')
const { ROLES } = await import('../auth/roles')

describe('CallLogs page', () => {
  it('renders filters, loading skeleton and export only for admin/manager', () => {
    const admin = renderToStaticMarkup(createElement(CallLogs, { role: ROLES.find(r => r.id === 'admin')!, email: 'a@x.com' }))
    expect(admin).toContain('Call logs')
    expect(admin).toContain('Export CSV')
    expect(admin).toContain('>Agent<')
    expect(admin).toContain('Today')
    const exec = renderToStaticMarkup(createElement(CallLogs, { role: ROLES.find(r => r.id === 'executive')!, email: 'e@x.com' }))
    expect(exec).not.toContain('Export CSV')
    expect(exec).not.toContain('>Agent<')
  })
})
