import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LEAD_VIEWS } from './crmSettings'
import { GreBadge, isGreLead } from './GreBadge'
import { GRE_DESK_SOURCE, matchesLeadView, visibleLeadViews, type LeadViewContext } from './leadViews'

const ctx = { email: 'a@x.com', today: '2026-12-21' } as LeadViewContext
const match = (lead: Record<string, unknown>) => matchesLeadView('gre-desk', lead, ctx)

describe('Walk-in (GRE) quick filter', () => {
  it('matches GRE desk leads only, and not archived ones', () => {
    expect(GRE_DESK_SOURCE).toBe('GRE desk')
    expect(match({ id: 'L1', firstSource: 'GRE desk' })).toBe(true)
    expect(match({ id: 'L2', firstSource: 'Meta Ads' })).toBe(false)
    expect(match({ id: 'L3', source: 'GRE desk' })).toBe(false)
    expect(match({ id: 'L4' })).toBe(false)
    expect(match({ id: 'L5', firstSource: 'GRE desk', archived: 1 })).toBe(false)
    expect(match({ id: 'L6', firstSource: 'GRE desk', archived: true })).toBe(false)
  })
  it('shows as a chip for every role by default and can be hidden by admin', () => {
    expect(visibleLeadViews(DEFAULT_LEAD_VIEWS).map(v => v.label)).toContain('Walk-in (GRE)')
    expect(visibleLeadViews({ ...DEFAULT_LEAD_VIEWS, 'gre-desk': { label: 'x', visible: false } }).map(v => v.id)).not.toContain('gre-desk')
  })
})

describe('GRE desk badge', () => {
  it('renders only for GRE desk leads', () => {
    expect(isGreLead({ firstSource: 'GRE desk' })).toBe(true)
    expect(isGreLead({ firstSource: 'Website' })).toBe(false)
    expect(renderToStaticMarkup(createElement(GreBadge, { row: { firstSource: 'GRE desk' } }))).toContain('GRE desk')
    expect(renderToStaticMarkup(createElement(GreBadge, { row: { firstSource: 'Website' } }))).toBe('')
  })
  it('is wired into the table row, phone card, drawer and record page for leads', () => {
    expect(readFileSync('src/App.tsx', 'utf8').match(/<GreBadge row=\{r\} \/>/g)).toHaveLength(2)
    expect(readFileSync('src/crm/RecordDrawer.tsx', 'utf8')).toContain("config.module === 'leads' && <GreBadge")
    expect(readFileSync('src/pages/RecordPage.tsx', 'utf8')).toContain("config.module === 'leads' && <GreBadge")
  })
})
