import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_PERMISSIONS, PAGE_LABELS, ROLES, canView, isPageId, withPermissions, type Role } from './roles'
import { buildDirectory, roleForUser, sanitizeAccessData } from './directory'
import { tabsFor } from '../nav'

// E0.2 edge cases: the Approvals page is admin + manager only; the functions index keeps every export it had.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const role = (id: string) => ROLES.find(item => item.id === id) as Role

describe('approvals page access', () => {
  it('is a known page with a label', () => {
    expect(isPageId('approvals')).toBe(true)
    expect(PAGE_LABELS.approvals).toBe('Approvals')
  })
  it('admin and manager can view it', () => {
    expect(canView(role('admin'), 'approvals')).toBe(true)
    expect(canView(role('manager'), 'approvals')).toBe(true)
  })
  it('executive, accounts and hr cannot', () => {
    for (const id of ['executive', 'accounts', 'hr']) expect(canView(role(id), 'approvals'), id).toBe(false)
  })
  it('only admin and manager among the built-in roles', () => {
    expect(ROLES.filter(item => canView(item, 'approvals')).map(item => item.id).sort()).toEqual(['admin', 'manager'])
  })
  it('a landing setting cannot grant approvals to a role without it', () => {
    const permissions = { ...DEFAULT_PERMISSIONS, landing: { executive: 'approvals', accounts: 'approvals' } } as typeof DEFAULT_PERMISSIONS
    expect(withPermissions(role('executive'), permissions).home).not.toBe('approvals')
    expect(canView(withPermissions(role('accounts'), permissions), 'approvals')).toBe(false)
  })
  it('a custom role without approvals in its view does not get it', () => {
    const data = sanitizeAccessData({ roles: [{ id: 'auditor', label: 'Auditor', description: '', home: 'dashboard', view: ['dashboard', 'deals'], create: [], ownOnly: false }], users: [], overrides: {}, removed: [] })
    const auditor = buildDirectory(data).roles.find(item => item.id === 'auditor')
    if (auditor) expect(canView(auditor, 'approvals')).toBe(false)
  })
  it('a user whose role id is unknown does not get approvals', () => {
    const directory = buildDirectory(sanitizeAccessData({ roles: [], users: [], overrides: {}, removed: [] }))
    const ghost = roleForUser(directory, { name: 'Ghost', email: 'ghost@sterlitee.com', roleId: 'ghost', status: 'Active', builtIn: false })
    expect(canView(ghost, 'approvals')).toBe(false)
  })
  it('a hand-built role object with an unknown id and empty view does not get it', () => {
    expect(canView({ id: 'nobody', label: '', person: '', email: '', description: '', home: 'dashboard', view: [], create: [] }, 'approvals')).toBe(false)
  })
  it('mobile tabs never show approvals to roles without access', () => {
    for (const id of ['executive', 'accounts', 'hr']) expect(tabsFor(role(id))).not.toContain('approvals')
  })
})

describe('App shell wiring for approvals', () => {
  const app = read('../App.tsx')
  it('has a nav entry and a guarded route', () => {
    expect(app).toMatch(/\{ id: 'approvals', label: 'Approvals', icon: \w+ \}/)
    expect(app).toMatch(/allowed && page === 'approvals' && <ApprovalsPage \/>/)
  })
  it('the Approvals nav entry is part of a rendered nav group (navItems list), so admin and manager actually see it', () => {
    const groups = [...app.matchAll(/navItems\(\[([^\]]*)\]\)/g)].map(match => match[1])
    expect(groups.length).toBeGreaterThan(0)
    expect(groups.some(group => group.includes("'approvals'"))).toBe(true)
  })
})

describe('functions index exports', () => {
  const index = read('../../functions/src/index.ts')
  const BEFORE_E02 = [
    'adminCreateUser', 'adminResetPassword', 'adminSetDisabled', 'adminDeleteUser', 'signInWithUsername', 'changeOwnPassword',
    'googleAdsLead', 'websiteLead', 'metaLead', 'websiteSlots', 'calendarSync', 'hrClear', 'hrDecide', 'hrSubmit', 'hrFnf', 'hrPayrollApprove', 'hrPayrollCompute',
    'hrIssueLetter', 'hrOffboard', 'hrDaily', 'accessSyncOnLogin', 'logClientError', 'leadStatusTriggers', 'visitDoneTrigger', 'nightlyRescore', 'escalateOverdueFollowUps',
    'leadContactTrigger', 'dealBookingPayments', 'dealUnitStatus', 'summaryNightly', 'summaryOnDeal', 'summaryOnLead', 'summaryOnUnit', 'summaryOnVisit',
    'notifyLeadAssigned', 'notifyTasksDue', 'mcubeCall', 'mcubeEvent', 'qConfig', 'qLoad', 'qSave', 'qUploadUrl', 'qSubmit',
  ]
  const exported = new Set([
    ...[...index.matchAll(/^export const (\w+)/gm)].map(match => match[1]),
    ...[...index.matchAll(/^export \{([^}]*)\} from/gm)].flatMap(match => match[1].split(',').map(name => name.trim().split(/\s+as\s+/).pop() as string)),
  ])
  it('every export from before E0.2 is still there', () => {
    for (const name of BEFORE_E02) expect(exported.has(name), name).toBe(true)
  })
  it('the three phase 3 barrels are re-exported exactly once', () => {
    for (const barrel of ['approvalsExports', 'inventoryExports', 'pricingExports']) expect(index.split(`export * from './phase3/${barrel}'`).length - 1, barrel).toBe(1)
  })
  it('no barrel exports a name the index already exports (export * would silently drop it)', () => {
    for (const barrel of ['approvalsExports', 'inventoryExports', 'pricingExports']) {
      const source = read(`../../functions/src/phase3/${barrel}.ts`)
      const names = [
        ...[...source.matchAll(/^export const (\w+)/gm)].map(match => match[1]),
        ...[...source.matchAll(/^export \{([^}]*)\} from/gm)].flatMap(match => match[1].split(',').map(name => name.trim().split(/\s+as\s+/).pop() as string)),
      ]
      for (const name of names) expect(exported.has(name), `${barrel}: ${name}`).toBe(false)
    }
  })
})
