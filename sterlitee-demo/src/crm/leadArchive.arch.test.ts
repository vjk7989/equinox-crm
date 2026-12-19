import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildLeadViewContext, isArchived, matchesLeadView } from './leadViews'
import { myDayItems } from '../pages/myDay'
import { DEFAULT_STATUSES } from './leadStatuses'

// AC3/AC6/AC7 at the app layer. App.tsx has no exported seam, so the wiring is checked on source, like RecordPage.ux.test.ts.
type Row = Record<string, any>
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const app = read('../App.tsx')
const page = read('../pages/RecordPage.tsx')
const drawer = read('./RecordDrawer.tsx')
const signIn = read('../pages/SignInActivity.tsx')

const TODAY = '2026-12-19'
const OPEN = DEFAULT_STATUSES.find(status => !status.isFinal)!.id
const lead = (id: string, extra: Row = {}): Row => ({ id, name: id, exec: 'Ravi', execEmail: 'ravi@x.com', status: OPEN, created: TODAY, followUpDate: '2026-12-01', ...extra })
// Mirrors App.tsx: store.leads = everything.leads without archived rows; tasks/visits are passed through as-is.
const appStore = (everything: Record<string, Row[]>) => ({ ...everything, leads: everything.leads.filter(row => !isArchived(row)) })

describe('isArchived', () => {
  it.each([[1, true], [0, false], [true, true], ['true', false], ['1', false], [null, false], [undefined, false], [2, false]])('archived = %p -> %p', (value, expected) => {
    expect(isArchived({ id: 'x', archived: value })).toBe(expected)
  })
  it('a row with no archived key is live', () => { expect(isArchived({ id: 'x' })).toBe(false) })
})

describe('AC3: archived leads are hidden from lists, views and My Day', () => {
  const everything = {
    leads: [lead('live'), lead('gone', { archived: 1 })],
    tasks: [
      { id: 't-live', leadId: 'live', exec: 'Ravi', status: 'Open', start: `${TODAY}T10:00`, title: 'Call live' },
      { id: 't-gone', leadId: 'gone', exec: 'Ravi', status: 'Open', start: `${TODAY}T11:00`, title: 'Call gone' },
      { id: 't-gone-old', leadId: 'gone', exec: 'Ravi', status: 'Open', start: '2026-12-10T11:00', title: 'Overdue gone' },
    ],
    visits: [] as Row[],
  }
  const store = appStore(everything)

  it('store.leads drops the archived lead', () => { expect(store.leads.map(row => row.id)).toEqual(['live']) })
  it('My Day new/overdue/all leads exclude the archived lead', () => {
    const day = myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY)
    expect(day.leads.map(row => row.id)).toEqual(['live'])
    expect(day.newLeads.map(row => row.id)).toEqual(['live'])
    expect(day.overdueLeads.map(row => row.id)).toEqual(['live'])
  })
  it("My Day today's tasks exclude an archived lead's open follow-up", () => {
    const day = myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY)
    expect(day.tasks.map(row => row.id)).toEqual(['t-live'])
  })
  it("My Day overdue tasks exclude an archived lead's open follow-up", () => {
    const day = myDayItems(store, 'Ravi', DEFAULT_STATUSES, TODAY)
    expect(day.overdueTasks.map(row => row.id)).toEqual([])
  })
  it('lead views (my-leads, overdue, new-today) never match because the archived row is not in store.leads', () => {
    const ctx = buildLeadViewContext({ email: 'ravi@x.com', today: TODAY, tasks: everything.tasks, visits: [], doneVisitStatuses: [], isFinal: () => false })
    for (const view of ['my-leads', 'overdue', 'new-today'] as const) expect(store.leads.filter(row => matchesLeadView(view, row, ctx)).map(row => row.id)).toEqual(['live'])
  })
  it('all leads archived: store.leads is empty and My Day shows no leads', () => {
    const allGone = appStore({ ...everything, leads: [lead('a', { archived: 1 }), lead('b', { archived: 1 })] })
    expect(allGone.leads).toEqual([])
    const day = myDayItems(allGone, 'Ravi', DEFAULT_STATUSES, TODAY)
    expect([day.leads, day.newLeads, day.overdueLeads].every(list => list.length === 0)).toBe(true)
  })
})

describe('AC3: App wiring (source)', () => {
  it('store.leads filters out archived leads', () => {
    expect(app).toMatch(/leads: everything\.leads\.filter\(lead => !isArchived\(lead\)\)/)
  })
  it('everything.leads is used only for the archived list, the store filter and admin open-by-id', () => {
    const uses = app.split('\n').filter(line => line.includes('everything.leads'))
    expect(uses).toHaveLength(3)
    expect(uses.some(line => line.includes('archivedLeads'))).toBe(true)
    expect(uses.some(line => /role\.id === 'admin' \? everything\.leads/.test(line))).toBe(true)
  })
  it('dashboard, My Day, reminders and list views get store, not everything', () => {
    expect(app).toMatch(/<MyDay store=\{store\}/)
    expect(app.split('\n').find(line => line.includes('useWhatsAppReminders({'))).toContain('leads: store.leads')
    expect(app).not.toMatch(/<MyDay store=\{everything\}/)
  })
  it('only admin gets archivedRows (the Archived toggle)', () => {
    expect(app).toMatch(/archivedRows=\{cfg\.id === 'leads' && role\.id === 'admin' \? archivedLeads : undefined\}/)
  })
  it('Archived toggle switches the list to archivedRows and clears selection and view', () => {
    expect(app).toMatch(/const baseRows = showArchived \? archivedRows : liveRows/)
    expect(app).toMatch(/setShowArchived\(!showArchived\); setView\(''\); setSelected\(new Set\(\)\)/)
  })
  it('non-admin opening an archived lead by URL does not get it (openableRows uses store for non-admin)', () => {
    expect(app).toMatch(/recordConfig\.module === 'leads' && role\.id === 'admin' \? everything\.leads : store\[recordConfig\.module\]/)
  })
})

describe('AC1: no client UI path deletes a lead', () => {
  it('RecordDrawer for leads gets onDelete only for admin, and it archives instead of removing', () => {
    const line = app.split('\n').find(text => text.includes('<RecordDrawer'))!
    const leadBranch = line.slice(line.indexOf("onDelete={cfg.id === 'leads'"), line.indexOf(': () => { if (confirm(`Delete'))
    expect(leadBranch).toContain("role.id === 'admin'")
    expect(leadBranch).toContain('actions.patch(open.id, { archived: 1')
    expect(leadBranch).not.toContain('actions.remove')
  })
  it('RecordDrawer hides the delete button when onDelete is absent', () => {
    expect(drawer).toMatch(/onDelete\?: \(\) => void/)
  })
  it('RecordPage has no Delete-lead confirmation left', () => {
    expect(page).not.toMatch(/Delete lead/)
    expect(page).toMatch(/Archive lead/)
  })
})

describe('AC4/AC6: restore and reassign wiring', () => {
  it('RecordPage restore clears all three fields', () => {
    expect(app).toMatch(/patch\(openRecord\.id, \{ archived: 0, archivedAt: '', archivedBy: '' \}\)/)
  })
  it('Restore button shows only on an archived lead with an onRestore handler', () => {
    expect(page).toMatch(/\{archived && onRestore && <button/)
    expect(page).toMatch(/const archived = record\.archived === 1/)
  })
  it('admin can open an archived lead page, so single reassign is reachable', () => {
    expect(app).toMatch(/openableRows = recordConfig \? \(recordConfig\.module === 'leads' && role\.id === 'admin' \? everything\.leads/)
  })
  it('bulk assign runs on the visible (possibly archived) selection via patchMany', () => {
    expect(app).toMatch(/askBulk\('assign', person\.name, ids => actions\.patchMany\?\.\(ids, assignChanges\(person, reasonRef\.current\)\)\)/)
  })
})

describe('AC7: archive and restore write audit events', () => {
  it('RecordPage archive logs record_archived', () => { expect(app).toMatch(/logAudit\('record_archived'/) })
  it('RecordPage restore logs record_restored', () => { expect(app).toMatch(/logAudit\('record_restored'/) })
  it('drawer archive (list view) also logs record_archived', () => {
    const line = app.split('\n').find(text => text.includes('<RecordDrawer'))!
    expect(line).toMatch(/archived: 1[^}]*\}\);?[^}]*logAudit\('record_archived'/)
  })
  it('Sign-in activity has labels for both events', () => {
    expect(signIn).toMatch(/record_archived: 'Lead archived'/)
    expect(signIn).toMatch(/record_restored: 'Lead restored'/)
  })
})
