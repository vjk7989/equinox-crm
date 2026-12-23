import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PAGE_LABELS } from '../auth/roles'
import { SETTINGS_TABS, resolveLegacyPage } from '../nav'
import { pageNeeds } from './pageNeeds'
import { RECORD_IDS } from './records'

const ALL = [...RECORD_IDS].sort()
const sorted = (page: string) => [...pageNeeds(page)].sort()

describe('pageNeeds', () => {
  it.each(['approvals', 'call-logs', 'bookings', 'receivables', 'service', 'payables', 'commissions', 'bank-cash', 'profitability', 'tax-registers', 'my-hr', 'hr-employees', 'hr-recruitment', 'hr-attendance', 'hr-payroll', 'hr-exits', 'hr-settings'])('%s opens no record collection', page => {
    expect(pageNeeds(page)).toEqual([])
  })
  it.each(['leads', 'deals', 'visits', 'tasks', 'inventory', 'my-day', 'payments', 'team', 'whatsapp', 'settings/users', 'settings/statuses'])('%s loads leads, deals, visits, tasks and units together', page => {
    expect(sorted(page)).toEqual(expect.arrayContaining(['deals', 'inventory', 'leads', 'tasks', 'visits']))
  })
  it('pages that total money load payments', () => {
    for (const page of ['payments', 'collections-overview', 'hr-performance', 'dashboard', 'settings/data']) expect(pageNeeds(page), page).toContain('payments')
  })
  it('the dashboard, data export and unknown pages load everything', () => {
    for (const page of ['dashboard', 'settings/data', 'no-such-page', 'toString', 'settings/undefined']) expect(sorted(page), page).toEqual(ALL)
  })
  it('every page and settings tab has an entry or falls back to everything', () => {
    const pages = [...Object.keys(PAGE_LABELS).filter(id => id !== 'settings').map(resolveLegacyPage), ...SETTINGS_TABS.map(tab => 'settings/' + tab.id)]
    for (const page of pages) expect(pageNeeds(page).every(id => RECORD_IDS.includes(id)), page).toBe(true)
  })
})

describe('an account with no role (source)', () => {
  const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')
  it('is flagged only by a role read that came back, and gets the no-access screen instead of a skeleton', () => {
    expect(read('../auth/useSharedDocuments.ts')).toMatch(/setNoRole\(!isKnownAccess\(next\)\)/)
    expect(read('../App.tsx')).toMatch(/if \(!user \|\| !role \|\| noRole \|\| settingsLoading\) return <><NoAccess email=\{email\} loading=\{!noRole && \(awaitingFirstSync \|\| settingsLoading\)\}/)
  })
})

describe('collections open on demand (source)', () => {
  const hook = readFileSync(new URL('../auth/useSharedDocuments.ts', import.meta.url), 'utf8')
  it('subscribes only to wanted collections and never drops one because another page opened', () => {
    expect(hook).toMatch(/allowed\.filter\(subscription => wanted\.has\(subscription\.id\)\)/)
    expect(hook).toMatch(/setWanted\(current => new Set\(\[\.\.\.current, \.\.\.ids\]\)\)/)
  })
  it('a write to a collection without its first snapshot waits for it', () => {
    expect(hook).toMatch(/if \(canPlan\(id\)\) return apply\(\)/)
    expect(hook).toMatch(/whenLoaded\(id\)\.then\(apply/)
  })
})
