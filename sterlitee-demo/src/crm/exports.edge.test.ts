import { createElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '../auth/miniRender.testutil'

const remote = vi.hoisted(() => ({ call: vi.fn(), logAudit: vi.fn(), rows: {} as Record<string, object[]>, calls: [] as object[] }))
vi.mock('react', async original => (await import('../auth/miniRender.testutil')).miniHooks(await original<typeof import('react')>()))
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))
vi.mock('../auth/activityLog', () => ({ logAudit: remote.logAudit }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
vi.mock('firebase/firestore', async original => ({
  ...(await original<typeof import('firebase/firestore')>()),
  collection: (_db: unknown, name: string) => ({ name }), where: () => ({}), query: (source: object) => source,
  getDocs: async ({ name }: { name: string }) => ({ docs: (remote.rows[name] ?? []).map((data, index) => ({ id: String(index), data: () => data })) }),
}))
vi.mock('./callLogs', async original => ({ ...(await original<typeof import('./callLogs')>()), fetchCalls: async () => ({ calls: remote.calls, more: false }) }))

import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import type { Deal, Lead, Payment } from '../data'
import { ROLES } from '../auth/roles'
import { CallLogs } from '../pages/CallLogs'
import { DataSection } from '../pages/crmSettings/DataSection'
import { GreRegisterSection } from '../pages/crmSettings/GreRegisterSection'
import { InventoryReports } from '../pages/inventory/InventoryReports'
import { MetaAds } from '../pages/MetaAds'
import { DEFAULT_CRM_SETTINGS, EXPORT_DATASETS } from './crmSettings'
import { csvCell, downloadPermitted, leadColumns, toCsv } from './csvExport'
import { DEFAULT_FORMS } from './formSettings'
import { dryRun, mapColumns, parseCsv, targetsFor, type ImportContext } from './leadImport'
import { DEFAULT_STATUSES } from './leadStatuses'

// Loaded by path at run time: the build's type check covers this file with an older library than the server code needs.
const { watermark } = await vi.importActual<{ watermark: (name: string, email: string, now: Date) => string }>('../../functions/src/security/exportPermitLib')
const NOW = new Date('2026-12-22T08:35:00Z')
const MARK = watermark('Asha', 'asha@x.com', NOW)
const files: { name: string; blob: Blob }[] = []
const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const permitCalls = () => remote.call.mock.calls.filter(([name]) => name === 'exportPermit')

beforeEach(() => {
  vi.clearAllMocks()
  remote.call.mockReset().mockResolvedValue({ data: { watermark: MARK } })
  files.length = 0
  let blob: Blob
  vi.stubGlobal('URL', { createObjectURL: (made: Blob) => { blob = made; return 'blob:x' }, revokeObjectURL: () => {} })
  vi.stubGlobal('document', { createElement: () => { const link = { href: '', download: '', click: () => void files.push({ name: link.download, blob }), remove: () => {} }; return link }, body: { appendChild: () => {} } })
  const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10)
  remote.rows = { meta_ad_stats: ['c1', 'c2'].map(campaignId => ({ date: today, campaignId, campaignName: `Villa, "${campaignId}"\nlaunch`, adsetId: 's', adsetName: 's', adId: 'a', adName: 'a', spend: 10, impressions: 1, clicks: 1, metaLeads: 1 })) }
  remote.rows.gre_checkins = [1, 2].map(id => ({ date: today, time: '10:00', category: 'direct', name: 'Rao, "A"\nB', mobile: `987654321${id}`, createdAt: `${today}T0${id}:00:00Z` }))
  remote.calls = [1, 2, 3].map(id => ({ id: String(id), at: new Date().toISOString(), direction: 'inbound', status: 'Answered', customerNumber: `987654321${id}`, leadId: '', leadName: 'Rao, A\nB', agent: 'Asha', agentEmail: 'asha@x.com', durationSec: 5, recordingUrl: '', disconnectedBy: '' }))
})
afterEach(() => vi.unstubAllGlobals())

const refuse = (code: string, message: string) => remote.call.mockRejectedValue(Object.assign(new Error(message), { code }))

describe('downloadPermitted', () => {
  it('makes no file before the permit arrives', async () => {
    let allow: (value: unknown) => void = () => {}
    remote.call.mockReturnValue(new Promise(resolve => { allow = resolve }))
    const done = downloadPermitted('leads', 'a.csv', 'h\r\n1\r\n', 1)
    await settle()
    expect(files).toHaveLength(0)
    allow({ data: { watermark: MARK } })
    expect(await done).toBe('')
    expect(files).toHaveLength(1)
    expect(files[0].name).toBe('a.csv')
  })
  it.each([
    ['functions/permission-denied', 'Your role cannot export this data', 'Your role cannot export this data'],
    ['functions/resource-exhausted', 'Export limit reached. Try again later.', 'Export limit reached. Try again later.'],
    ...['functions/unavailable', 'functions/internal', 'functions/not-found', 'functions/deadline-exceeded', 'functions/unauthenticated'].map(code => [code, code.toUpperCase(), "Couldn't export. Check your connection and try again."]),
  ])('%s: no file and a clear message', async (code, message, shown) => {
    refuse(code, message)
    expect(await downloadPermitted('leads', 'a.csv', 'h\r\n', 0)).toBe(shown)
    expect(files).toHaveLength(0)
  })
  it.each([[{ data: {} }], [{ data: { watermark: '' } }], [{ data: null }], [undefined]])('an answer without a watermark (%j) makes no file', async answer => {
    remote.call.mockResolvedValue(answer)
    expect(await downloadPermitted('leads', 'a.csv', 'h\r\n', 0)).toContain("Couldn't export")
    expect(files).toHaveLength(0)
  })
  it.each(['Rao, A', 'A "Boss" Rao', '=cmd|calc!A1', '+1', '@x', "'-", 'two\r\nlines\tand tab', 'क (x) 🙂', '', '   ', 'x'.repeat(300)])('the name %j leaves one correctly quoted last line', async name => {
    const mark = watermark(name, 'asha@x.com', NOW)
    remote.call.mockResolvedValue({ data: { watermark: mark } })
    await downloadPermitted('leads', 'a.csv', 'Name,Phone\r\nB,9876543210\r\n', 1)
    const lines = (await files[0].blob.text()).split('\r\n')
    expect(lines).toHaveLength(4)
    expect(lines[3]).toBe('')
    expect(lines[2]).toBe(csvCell(mark))
    expect(lines[2]).toMatch(/^"?Exported by /)
    expect(lines[2].startsWith('"') ? JSON.stringify(lines[2].slice(1, -1).replace(/""/g, '"')) : JSON.stringify(lines[2])).toBe(JSON.stringify(mark))
    if (/[",]/.test(mark)) expect(lines[2]).toMatch(/^"[\s\S]*"$/)
  })
})

describe('an exported lead file imports again', () => {
  const context = (existing: ImportContext['existing'] = []): ImportContext => ({ lists: DEFAULT_LISTS, forms: DEFAULT_FORMS, phoneLength: 10, customDefs: [], role: 'admin', staff: [{ email: 'asha@x.com', name: 'Asha' }], existing, importer: { email: 'b@x.com', name: 'Boss' }, defaultStatus: 'new', now: NOW, newId: () => 'L' })
  const leads = [
    { id: 'L1', name: 'Rao, "A"', phone: '9876543210', email: 'r@x.com', status: 'new', exec: 'Asha' },
    { id: 'L2', name: MARK, phone: '+91 98765 43211', email: '', status: 'new', exec: 'Asha' },
    { id: 'L3', name: '=SUM(A1)', phone: '', email: 'c@x.com', status: 'new', exec: 'Asha', city: '' },
  ] as unknown as Lead[]
  const columns = leadColumns({ lists: DEFAULT_LISTS, statuses: DEFAULT_STATUSES })
  const read = (text: string, existing?: ImportContext['existing']) => { const rows = parseCsv(text); return dryRun(rows, mapColumns(rows[0], targetsFor([])), context(existing)) }
  const file = async (mark = MARK) => {
    remote.call.mockResolvedValue({ data: { watermark: mark } })
    await downloadPermitted('leads', 'a.csv', toCsv(columns, leads), leads.length)
    return new TextDecoder('utf-8', { ignoreBOM: true }).decode(await files[0].blob.arrayBuffer())
  }
  it.each(['Asha', 'Rao, A', 'A "B" C', 'A (B) C', '', 'two\nlines', 'x; y'])('exported by %j: every lead is new, with no extra or error row', async name => {
    expect(read(await file(watermark(name, 'asha@x.com', NOW))).counts).toEqual({ new: 3, duplicate: 0, invalid: 0 })
  })
  it('into the same CRM: only true duplicates are reported', async () => {
    expect(read(await file(), leads as ImportContext['existing']).counts).toEqual({ new: 0, duplicate: 3, invalid: 0 })
  })
  it('after a spreadsheet saved it with padded cells, semicolons or no last line break', async () => {
    const text = await file()
    const rows = parseCsv(text)
    const pad = (mark: string, by: string) => rows.map(row => row.map(csvCell).map(cell => (cell.includes(by) && !cell.startsWith('"') ? `"${cell}"` : cell)).join(by)).join('\n') + '\n' + csvCell(mark) + by.repeat(columns.length - 1)
    expect(read(pad(MARK, ',')).counts).toEqual({ new: 3, duplicate: 0, invalid: 0 })
    expect(read(pad(MARK, ';')).counts).toEqual({ new: 3, duplicate: 0, invalid: 0 })
    expect(read(text.trimEnd()).counts.invalid).toBe(0)
  })
  it('keeps a lead whose text is or resembles the watermark', () => {
    expect(read(`Name,Phone\n"${MARK}",9876543210`).counts.new).toBe(1)
    const near = ['Exported by Asha', 'Exported by Asha (asha@x.com) on 22 Dec 2026', `${MARK} call back`]
    expect(parseCsv(['Name', ...near].join('\n'))).toHaveLength(4)
  })
})

type Screen = { dataset: string; label: string; rows: number; element: () => ReactElement }
const notify = vi.fn()
const units = [{ id: 'V1', status: 'Open, x' }, { id: 'V2', status: 'Open\ny' }]
const dataSection = () => createElement(DataSection, { isAdmin: true, lists: DEFAULT_LISTS, statuses: DEFAULT_STATUSES, leads: [{ id: 'L1', name: 'A\nB', status: 'new' }, { id: 'L2', name: 'C, D', status: 'new' }] as unknown as Lead[], deals: [{ id: 'D1' }] as unknown as Deal[], payments: [{ id: 'P1' }, { id: 'P2' }, { id: 'P3' }] as unknown as Payment[], notify })
const SCREENS: Screen[] = [
  { dataset: 'leads', label: 'Export Leads', rows: 2, element: dataSection },
  { dataset: 'deals', label: 'Export Deals', rows: 1, element: dataSection },
  { dataset: 'payments', label: 'Export Payments', rows: 3, element: dataSection },
  { dataset: 'call-logs', label: 'Export CSV', rows: 3, element: () => createElement(CallLogs, { role: ROLES.find(role => role.id === 'manager')!, email: 'm@x.com' }) },
  { dataset: 'meta-ads', label: 'CSV', rows: 2, element: () => createElement(MetaAds) },
  { dataset: 'inventory-reports', label: 'Export units', rows: 2, element: () => createElement(InventoryReports, { units: units as never, events: [], lists: DEFAULT_LISTS, rates: null, types: [], bookedStatuses: [], unsoldStatuses: [], velocityPerMonth: 0 }) },
  { dataset: 'gre-register', label: 'Download CSV', rows: 2, element: () => createElement(GreRegisterSection, { settings: DEFAULT_CRM_SETTINGS, save: () => undefined, notify, roles: [], isAdmin: true }) },
]
const open = async (screen: Screen) => { const view = mount(screen.element); await settle(); await view.settle(); await settle(); await view.settle(); return view }

describe('every listed export', () => {
  it('covers the whole dataset list', () => expect(SCREENS.map(screen => screen.dataset).sort()).toEqual(EXPORT_DATASETS.map(item => item.id).sort()))

  it.each(SCREENS)('$dataset: asks first, and the row count is the number of rows in the file', async screen => {
    const view = await open(screen)
    view.click(view.button(screen.label))
    await settle()
    expect(permitCalls()).toEqual([['exportPermit', { dataset: screen.dataset, rows: screen.rows }]])
    expect(files).toHaveLength(1)
    const text = await files[0].blob.text()
    expect(parseCsv(text)).toHaveLength(screen.rows + 1)
    expect(text.endsWith(`\n${csvCell(MARK)}\r\n`)).toBe(true)
  })
  it.each(SCREENS)('$dataset: a refusal shows the message and makes no file; the next try works', async screen => {
    refuse('functions/resource-exhausted', 'Export limit reached. Try again later.')
    const view = await open(screen)
    view.click(view.button(screen.label))
    await settle()
    await view.settle()
    expect(files).toHaveLength(0)
    expect(remote.logAudit).not.toHaveBeenCalled()
    expect(view.text() + notify.mock.calls.flat().join()).toContain('Export limit reached. Try again later.')
    remote.call.mockResolvedValue({ data: { watermark: MARK } })
    view.click(view.button(screen.label))
    await settle()
    expect(files).toHaveLength(1)
  })
  it.each(SCREENS)('$dataset: a double click makes one file and one log entry', async screen => {
    const view = await open(screen)
    view.click(view.button(screen.label))
    view.click(view.button(screen.label))
    await settle()
    expect(permitCalls()).toHaveLength(1)
    expect(files).toHaveLength(1)
    expect(remote.logAudit.mock.calls.length).toBeLessThanOrEqual(1)
  })
})
