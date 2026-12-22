// LegalPage only gathers what a record can link to, so it is called as a function and its choices are read back.
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const lists = vi.hoisted(() => ({ rows: {} as Record<string, object[]>, refused: [] as string[], asked: {} as Record<string, unknown[]> }))
vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
vi.mock('../crm/receivablesClient', () => ({
  ownerFilter: (role: string, email: string) => (role === 'executive' ? [email] : []),
  useCollection: (name: string, _key: string, constraints: () => unknown[]) => {
    lists.asked[name] = constraints()
    return { rows: lists.rows[name] ?? [], failed: lists.refused.includes(name), loading: false, retry: () => {} }
  },
}))
vi.mock('./Legal', () => ({ Legal: () => null }))
vi.mock('../crm/mask', () => ({ useMaskName: () => (value: string) => value }))

const { LegalPage } = await import('./LegalPage')
const { LinkPicker } = await import('./LinkPicker')
const page = (roleId: string) => (LegalPage({ roleId, email: 'e@x.com', staff: [], roles: [] }) as ReactElement<any>).props
const picker = (choices: object, readOnly = false) => renderToStaticMarkup(createElement(LinkPicker, { links: [], choices, onChange: () => {}, readOnly }))

beforeEach(() => { lists.rows = {}; lists.refused = []; lists.asked = {} })

describe('what a legal record can link to', () => {
  it('names each record, tells twins apart by phone or unit, and leaves archived ones out', () => {
    lists.rows = {
      crm_customers: [{ id: 'c1', applicants: [{ name: 'Meena', phone: '+91 98765 43210' }] }],
      crm_deals: [{ id: 'd1', customer: 'Meena', unit: 'V12' }, { id: 'd2', customer: 'Old', archived: true }],
      crm_partners: [{ id: 'p1', name: 'Acme' }],
    }
    const { subjects, isAdmin } = page('manager')
    expect(isAdmin).toBe(false)
    expect(subjects.customer).toEqual([{ id: 'c1', label: 'Meena', hint: 'phone ending 3210' }])
    expect(subjects.deal).toEqual([{ id: 'd1', label: 'Meena', hint: 'V12' }])
    expect(subjects.partner).toEqual([{ id: 'p1', label: 'Acme', hint: '' }])
  })

  it('asks only for an executive\'s own deals and customers', () => {
    page('executive')
    expect(lists.asked.crm_deals).toEqual(['e@x.com'])
    expect(lists.asked.crm_customers).toEqual(['e@x.com'])
  })

  it('says which lists the role cannot read, and nothing for lists that are only empty', () => {
    lists.refused = ['crm_customers', 'crm_deals', 'crm_partners']
    const { subjects } = page('site-clerk')
    expect(subjects).toMatchObject({ customer: null, deal: null, partner: null, unit: [] })
    expect(picker(subjects)).toContain('Your role cannot read customers, deals, partners, so they cannot be linked here.')
    expect(picker(page('site-clerk').subjects, true)).toBe('')
    lists.refused = []
    expect(picker(page('manager').subjects)).not.toContain('cannot read')
  })
})
