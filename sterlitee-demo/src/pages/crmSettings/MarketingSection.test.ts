import { describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_MARKETING } from '../../../functions/src/marketing/mktLib'
import { DEFAULT_CRM_SETTINGS } from '../../crm/crmSettings'
import { formOf, MarketingSection, marketingErrors, settingsOf } from './MarketingSection'

vi.mock('../../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))

const html = (isAdmin: boolean) => renderToStaticMarkup(createElement(MarketingSection, { settings: DEFAULT_CRM_SETTINGS, save: () => undefined, notify: () => undefined, roles: [], isAdmin }))

describe('marketing section', () => {
  it('is for admins only, and starts from the defaults with email off', () => {
    expect(html(false)).not.toContain('input')
    const out = html(true)
    expect(out).toContain('value="Meta ads"')
    expect(out).toContain('value="90, 100"')
    expect(out).toContain('Lead sources in use:')
  })

  it('saves what it shows', () => {
    expect(settingsOf(formOf(DEFAULT_MARKETING))).toEqual(DEFAULT_MARKETING)
    expect(settingsOf({ ...formOf(DEFAULT_MARKETING), percents: ' 100, 50,', cpl: '1,500.50', email: true }).alerts).toEqual({ budgetPercents: [50, 100], cplPaise: 150050, inApp: true, email: true })
    expect(settingsOf({ ...formOf(DEFAULT_MARKETING), percents: '', groups: [] })).toMatchObject({ sourceGroups: [], alerts: { budgetPercents: [] } })
  })

  it('refuses what would be dropped silently', () => {
    const form = formOf(DEFAULT_MARKETING)
    expect(marketingErrors(form)).toEqual([])
    expect(marketingErrors({ ...form, percents: '90, x', cpl: 'abc' })).toHaveLength(2)
    expect(marketingErrors({ ...form, groups: [{ id: 'custom-1', label: '', channelId: '', sources: 'IVR, ivr' }] })).toHaveLength(3)
  })
})
