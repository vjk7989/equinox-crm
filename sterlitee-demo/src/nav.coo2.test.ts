import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { ROLES, type Role } from './auth/roles'
import { LEGACY_SETTINGS_TAB, SETTINGS_TABS, resolveLegacyPage, settingsTabsFor } from './nav'
import { SettingsPage } from './pages/SettingsPage'

// A8 edge cases: Settings tabs per role, legacy ids, one nav entry, HR none, #settings/<tab>.
const role = (id: string) => ROLES.find(item => item.id === id) as Role
const tabIds = (id: string) => settingsTabsFor(role(id)).map(tab => tab.id)

describe('settingsTabsFor', () => {
  it('admin gets every tab in order', () => {
    expect(tabIds('admin')).toEqual(SETTINGS_TABS.map(tab => tab.id))
  })
  it('HR has no Settings tabs at all', () => {
    expect(tabIds('hr')).toEqual([])
  })
  it('accounts has none; manager and executive only get what their pages allow', () => {
    expect(tabIds('accounts')).toEqual([])
    expect(tabIds('manager')).toEqual(['statuses', 'templates'])
    expect(tabIds('executive')).toEqual(['templates'])
  })
  it('a custom role with no view rights has no tabs; one with only crm-settings gets CRM Settings and Data', () => {
    const base = { ...role('hr'), id: 'custom', view: [] as Role['view'] }
    expect(settingsTabsFor(base)).toEqual([])
    expect(settingsTabsFor({ ...base, view: ['crm-settings'] }).map(tab => tab.id)).toEqual(['crm', 'data'])
  })
  it('tab ids are unique (hash routing relies on it)', () => {
    const all = SETTINGS_TABS.map(tab => tab.id)
    expect(new Set(all).size).toBe(all.length)
  })
})

describe('resolveLegacyPage', () => {
  it.each(Object.entries(LEGACY_SETTINGS_TAB))('legacy %s -> settings/%s', (legacy, tab) => {
    expect(resolveLegacyPage(legacy)).toBe(`settings/${tab}`)
  })
  it('keeps the sub-path of a legacy id', () => {
    expect(resolveLegacyPage('crm-settings/permissions')).toBe('settings/crm/permissions')
    expect(resolveLegacyPage('admin-console/users/x')).toBe('settings/users/users/x')
  })
  it('leaves non-legacy and new hashes untouched', () => {
    for (const hash of ['', 'leads', 'leads/L1', 'settings', 'settings/rates', 'hr-settings', 'my-day']) expect(resolveLegacyPage(hash)).toBe(hash)
  })
  it('does not match a prefix of a legacy id', () => {
    expect(resolveLegacyPage('rates-old')).toBe('rates-old')
    expect(resolveLegacyPage('templatesX/1')).toBe('templatesX/1')
  })
  it('every legacy target is a real tab id', () => {
    const ids = new Set(SETTINGS_TABS.map(tab => tab.id))
    for (const tab of Object.values(LEGACY_SETTINGS_TAB)) expect(ids.has(tab as string)).toBe(true)
  })
})

describe('SettingsPage render', () => {
  const tabs = [{ id: 'users', label: 'Users & roles' }, { id: 'rates', label: 'Rates' }]
  it('marks only the active tab selected', () => {
    const html = renderToStaticMarkup(createElement(SettingsPage, { tabs, active: 'rates', onTab: () => undefined, children: null }))
    expect(html).toMatch(/aria-selected="false"[^>]*>Users &amp; roles</)
    expect(html).toMatch(/aria-selected="true"[^>]*>Rates</)
    expect(html.match(/role="tab"/g)).toHaveLength(2)
  })
  it('an unknown active id selects nothing; no tabs renders an empty tablist', () => {
    expect(renderToStaticMarkup(createElement(SettingsPage, { tabs, active: 'nope', onTab: () => undefined, children: null }))).not.toMatch(/aria-selected="true"/)
    expect(renderToStaticMarkup(createElement(SettingsPage, { tabs: [], active: '', onTab: () => undefined, children: null }))).not.toMatch(/role="tab"/)
  })
})

describe('App wiring (source)', () => {
  const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')
  it('sidebar shows a single Settings entry only when the role has tabs', () => {
    expect(app).toMatch(/settingsTabs\.length \? NAV\.filter\(n => n\.id === 'settings'\) : \[\]/)
    expect(app).not.toMatch(/navItems\(\[[^\]]*'(admin-console|crm-settings|templates|lead-statuses|rates)'/)
  })
  it('tab clicks write #/settings/<tab>; an unknown tab id shows access denied', () => {
    expect(app).toMatch(/onTab=\{id => go\('settings\/' \+ id\)\}/)
    expect(app).toMatch(/!settingsTab && <AccessDenied/)
  })
  it('legacy hashes are resolved before routing', () => {
    expect(app).toMatch(/resolveLegacyPage\(hash/)
  })
})
