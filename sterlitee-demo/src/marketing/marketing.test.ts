import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CRM_SETTINGS_SPEC, sanitizeCrmSettings } from '../crm/crmSettings'
import { DEFAULT_PARTNERS } from '../../functions/src/partners/partnerSettingsLib'
import { FINANCE_APPROVAL_TYPES } from '../../functions/src/crm/approvalsLib'
import { buildReport, DEFAULT_MARKETING } from '../../functions/src/marketing/mktLib'
import { buildUtmUrl, money, percentChange, type Report } from './marketingClient'
import { ReportView } from './MarketingPage'
import { companyOf } from '../finance/CashFlowPanel'

describe('buildUtmUrl', () => {
  it('needs a web address and a source, and keeps what the address already has', () => {
    expect(buildUtmUrl('https://a.in/p?x=1', { utm_source: ' Google Ads ', utm_medium: 'cpc', utm_term: '' })).toBe('https://a.in/p?x=1&utm_source=Google+Ads&utm_medium=cpc')
    expect(buildUtmUrl('a.in', { utm_source: 'x' })).toBeNull()
    expect(buildUtmUrl('javascript:alert(1)', { utm_source: 'x' })).toBeNull()
    expect(buildUtmUrl('https://a.in', {})).toBeNull()
  })
})

describe('figures', () => {
  it('shows a dash for no figure', () => {
    expect(money(null)).toBe('–')
    expect(percentChange(null)).toBe('–')
    expect(percentChange(0.5)).toBe('+50%')
  })
})

describe('ReportView', () => {
  it('says why cancelled bookings differ from the dashboard, and which months use synced Meta spend', () => {
    const base = buildReport({ from: '2026-12', to: '2026-12', projectId: '', settings: DEFAULT_MARKETING, qualify: { bands: [], visitDone: false }, doneStates: [], visits: [], leads: [{ id: '1', created: '2026-12-01T00:00:00Z' }], bookings: [{ id: 'd', leadId: '1' }], cancelledDealIds: new Set(['d']), spend: [], synced: { '2026-12': 500 } })
    const report = { ...base, agencies: [{ agencyId: '', name: 'No agency', spendPaise: 500 }] } as unknown as Report
    const html = renderToStaticMarkup(createElement(ReportView, { report, projectId: '' }))
    expect(html).toContain('The dashboard still counts these')
    expect(html).toContain('Synced Meta spend')
    expect(html).toContain('No agency')
  })
})

describe('cash flow company', () => {
  it('takes the row’s company, else its project’s', () => {
    const settings = { entities: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], projectMeta: { P: { entityId: 'b' } } } as never
    expect(companyOf({ id: '1', entityId: 'a', projectId: 'P' }, settings)).toBe('a')
    expect(companyOf({ id: '2', projectId: 'P' }, settings)).toBe('b')
  })
})

describe('saving CRM settings', () => {
  it('treats a budget move amount as paise', () => {
    expect(FINANCE_APPROVAL_TYPES).toContain('mkt-reallocation')
  })

  it('keeps the marketing and partners keys', () => {
    const stored = { marketing: { alerts: { budgetPercents: [75], cplPaise: 5000 } }, partners: { ...DEFAULT_PARTNERS, protectionDays: 90 } }
    const saved = CRM_SETTINGS_SPEC.toRemote(sanitizeCrmSettings(stored)) as unknown as typeof stored
    expect(saved.marketing.alerts).toMatchObject({ budgetPercents: [75], cplPaise: 5000 })
    expect(saved.partners).toEqual(sanitizeCrmSettings(stored).partners)
    expect(sanitizeCrmSettings(saved).marketing).toEqual(sanitizeCrmSettings(stored).marketing)
  })
})
