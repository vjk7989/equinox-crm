import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const live = vi.hoisted(() => ({ notices: [] as Record<string, unknown>[], hr: false, loading: false }))
vi.mock('./store', () => ({
  useCollection: (path: string) => ({ rows: path === 'hr_notices' ? live.notices : [], loading: live.loading, error: '' }),
  useDocument: () => ({ data: null, loading: false, error: '' }),
  useEmployees: () => ({ rows: [], loading: false, error: '' }),
  useMyEmployee: () => ({ employee: { department: 'Sales' }, loading: false, error: '' }),
}))
vi.mock('../crm/context', () => ({ useCrm: () => ({ role: { id: 'x' }, user: { email: 'a@x.in', name: 'A' } }) }))
vi.mock('../auth/roles', () => ({ canCreate: () => live.hr }))
vi.mock('../firebase', () => ({ db: {}, storage: {} }))

const { NoticesCard } = await import('./NoticesCard')
const notice = (index: number, department: string) => ({ id: `n${index}`, title: `Notice ${index}.`, body: '', audience: 'department', department, from: '2020-01-01', to: '2099-12-31', requiresAck: false })
const render = (rows: Record<string, unknown>[], hr: boolean) => { Object.assign(live, { notices: rows, hr }); return renderToStaticMarkup(createElement(NoticesCard, { notify: () => {} })) }
const others = Array.from({ length: 50 }, (_, index) => notice(index, 'Finance'))

describe('notices for staff', () => {
  it('older notices stay reachable when the newest 50 are for another department', () => {
    const html = render([...others, notice(50, 'Sales')], false)
    expect(html).toContain('Load more')
    expect(html).not.toMatch(/Notice \d/)
  })
  it('shows nothing at all when no notice is for them and none are older', () => expect(render(others, false)).toBe(''))
  it('the department filter does not count the hidden notices as shown', () => {
    const html = render([notice(100, 'Sales'), ...others.slice(1)], false)
    expect(html).toContain('Notice 100.')
    expect(html).not.toContain('Load more')
  })
  it('HR with no notices sees the empty message', () => expect(render([], true)).toContain('No notices yet.'))
})
