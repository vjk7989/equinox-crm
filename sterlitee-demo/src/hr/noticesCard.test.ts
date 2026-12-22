import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const store = vi.hoisted(() => ({ notices: [] as Record<string, unknown>[], keys: [] as string[], error: '' }))
vi.mock('./store', () => ({
  useCollection: (_path: string, _constraints: unknown, key: string) => { store.keys.push(key); return { rows: store.notices, loading: false, error: store.error } },
  useDocument: () => ({ data: null, loading: false, error: '' }),
  useEmployees: () => ({ rows: [], loading: false, error: '' }),
  useMyEmployee: () => ({ employee: null, loading: false, error: '' }),
}))
vi.mock('../crm/context', () => ({ useCrm: () => ({ role: { id: 'admin' }, user: { email: 'a@x.in', name: 'A' } }) }))
vi.mock('../auth/roles', () => ({ canCreate: () => true }))
vi.mock('../firebase', () => ({ db: {}, storage: {} }))

const { NoticesCard } = await import('./NoticesCard')
const render = (count: number) => {
  store.notices = Array.from({ length: count }, (_, index) => ({ id: `n${index}`, title: `Notice ${index}.`, body: '', audience: 'all', from: '', to: '', requiresAck: false, createdAt: 1000 - index, createdBy: '' }))
  return renderToStaticMarkup(createElement(NoticesCard, { notify: () => {} }))
}

describe('notices are read 50 at a time', () => {
  it('exactly 50 shows them all with no button', () => {
    const html = render(50)
    expect(html).toContain('Notice 49.')
    expect(html).not.toContain('Load more')
  })
  it('a 51st row only signals that older ones exist', () => {
    const html = render(51)
    expect(html).not.toContain('Notice 50.')
    expect(html).toContain('Load more')
    expect(store.keys).toContain('50:0')
  })
})

describe('a failed notices load', () => {
  it('offers Retry instead of saying there are none', () => {
    store.error = 'Could not load. Check your connection.'
    const html = render(0)
    store.error = ''
    expect(html).toContain('load the notices.')
    expect(html).toContain('Retry')
    expect(html).not.toContain('No notices yet.')
  })
})
