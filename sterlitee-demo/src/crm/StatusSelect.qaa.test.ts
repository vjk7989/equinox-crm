import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({}))
vi.mock('firebase/storage', () => ({}))
vi.mock('firebase/auth', () => ({}))
vi.mock('../firebase', () => ({ db: {}, storage: {}, auth: {} }))

const { StatusSelect } = await import('./StatusSelect')
const { CrmContext } = await import('./context')
const { LEAD_SETTINGS_SPEC, buildGroups } = await import('./leadStatuses')

// QA-06: deal-driven statuses show greyed "(set by booking)" in the row list and cannot be picked; others can.
type Doc = ReturnType<typeof LEAD_SETTINGS_SPEC.fromRemote>
const render = (props: Record<string, unknown>, doc: Doc = LEAD_SETTINGS_SPEC.fromRemote(null)) =>
  renderToStaticMarkup(createElement(CrmContext.Provider, { value: { statuses: doc.statuses, groups: buildGroups(doc) } as never }, createElement(StatusSelect, { onChange: () => {}, ...props } as never)))
const optionOf = (html: string, id: string) => html.match(new RegExp(`<option value="${id}"[^>]*>[^<]*</option>`))?.[0] ?? ''

describe('QA-06 row status list', () => {
  const html = render({ value: 'pre-fresh' })
  it('deal-driven "Sold" is disabled and labelled (set by booking)', () => {
    expect(optionOf(html, 'sm-sold')).toMatch(/disabled=""/)
    expect(optionOf(html, 'sm-sold')).toContain('Sold (set by booking)')
  })
  it('non-deal-driven statuses are enabled with plain labels', () => {
    expect(optionOf(html, 'sm-sv-scheduled')).not.toMatch(/disabled/)
    expect(optionOf(html, 'sm-sv-scheduled')).toContain('>Site visit scheduled<')
    expect(optionOf(html, 'pre-callback')).not.toMatch(/disabled/)
  })
  it('only deal-driven options are disabled', () => {
    const disabled = [...html.matchAll(/<option value="([^"]*)" disabled=""/g)].map(m => m[1])
    expect(disabled).toEqual(['sm-sold'])
  })
})

describe('QA-06 edges', () => {
  it('a lead already at a deal-driven status still shows it selectable as current (not locked)', () => {
    const html = render({ value: 'sm-sold' })
    expect(optionOf(html, 'sm-sold')).not.toMatch(/disabled/)
    expect(optionOf(html, 'sm-sold')).not.toContain('(set by booking)')
  })
  it('legacy value "Booked" resolves to sm-sold and is treated as current', () => {
    expect(optionOf(render({ value: 'Booked' }), 'sm-sold')).not.toMatch(/disabled/)
  })
  it('the list filter (allLabel) does not lock deal-driven statuses', () => {
    const html = render({ value: '', allLabel: 'All statuses' })
    expect(optionOf(html, 'sm-sold')).not.toMatch(/disabled/)
    expect(optionOf(html, 'sm-sold')).not.toContain('(set by booking)')
  })
  it('handOnly=false explicitly unlocks', () => expect(optionOf(render({ value: 'pre-fresh', handOnly: false }), 'sm-sold')).not.toMatch(/disabled/))
  it('an admin-added deal-driven status is locked too', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ groups: ['G'], statuses: [{ id: 'a', label: 'Open', group: 'G', color: 'red', order: 0 }, { id: 'b', label: 'Registered', group: 'G', color: 'red', order: 1, dealDriven: true }] })
    const html = render({ value: 'a' }, doc)
    expect(optionOf(html, 'b')).toContain('Registered (set by booking)')
    expect(optionOf(html, 'b')).toMatch(/disabled=""/)
  })
  it('unknown stored value still renders an option instead of blanking', () => {
    expect(render({ value: 'gone-status' })).toMatch(/<option value="gone-status"[^>]*>Unknown status<\/option>/)
  })
  it('a label with HTML is escaped', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ groups: ['G'], statuses: [{ id: 'a', label: 'Open', group: 'G', color: 'red', order: 0 }, { id: 'b', label: '<b>x</b>', group: 'G', color: 'red', order: 1, dealDriven: true }] })
    expect(render({ value: 'a' }, doc)).not.toContain('<b>')
  })
})
