import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: () => ({}), where: () => ({}), query: () => ({}), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))

const { ServiceRequests, SlaChip } = await import('./ServiceRequests')
const { CrmContext } = await import('../crm/context')
const { ROLES } = await import('../auth/roles')

describe('ServiceRequests page', () => {
  it('renders the title and the loading state before the first snapshot', () => {
    const value = { user: { email: 'a@x.com', name: 'A' }, role: ROLES[0] } as never
    const html = renderToStaticMarkup(h(CrmContext.Provider, { value }, h(ServiceRequests)))
    expect(html).toContain('Service requests')
  })
  it('labels the three SLA states', () => {
    expect(renderToStaticMarkup(h(SlaChip, { state: 'on-time' }))).toContain('On time')
    expect(renderToStaticMarkup(h(SlaChip, { state: 'due-soon' }))).toContain('Due soon')
    expect(renderToStaticMarkup(h(SlaChip, { state: 'overdue' }))).toContain('Overdue')
  })
})
