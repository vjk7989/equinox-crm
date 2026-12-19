import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Documents } from '../auth/documents'
import { ROLES, type Role } from '../auth/roles'
import type { Unit } from '../data'
import { RECORD_STORES } from '../data/records'
import type { CostSheet, Rates } from './pricing'
import { DEFAULT_CRM_SETTINGS, type CrmSettings } from './crmSettings'
import { sanitizeLists } from '../../functions/src/crm/listsLib'

const activity = vi.hoisted(() => ({ createActivity: vi.fn() }))
vi.mock('../auth/leadActivities', () => activity)
const transaction = vi.hoisted(() => ({ bookUnitTransaction: vi.fn() }))
vi.mock('../data/crmCollections', () => transaction)
const client = vi.hoisted(() => ({ blockUnit: vi.fn(), extendBlock: vi.fn(), releaseBlock: vi.fn() }))
vi.mock('./unitControlsClient', () => client)

import { buildInventoryValue, costSheetSummary } from './inventoryActions'
import { COST_SHEET_TEMPLATE_ID, DEFAULT_TEMPLATES } from './templates'

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 4, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [{ dimension: '30 X 50', plotArea: 1500 }], plc: [],
}
const unit = (unitNo: string, extra: Partial<Unit> = {}): Unit => ({
  id: `V-${unitNo}`, project: 'P', tower: '', floor: 0, unitNo, config: 'Villa', carpet: 0, sba: 0,
  facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra,
})
const NOW = Date.now()
const FUTURE = NOW + 3600000
const block = (by: string) => ({ by, byName: 'Other', at: 0, until: FUTURE, extensions: 0 })

function setup(units: Unit[], crm: CrmSettings = DEFAULT_CRM_SETTINGS) {
  const docs: Record<string, unknown> = { inventory: RECORD_STORES.inventory.fromRemote({ added: units }), deals: RECORD_STORES.deals.empty, rates: { rates: RATES } }
  const notify = vi.fn()
  const value = buildInventoryValue({
    documents: { ...docs } as unknown as Documents,
    updateDocument: vi.fn((id: string, mutation: (doc: unknown) => unknown) => { docs[id] = mutation(docs[id]) }) as never,
    store: { leads: [{ id: 'L1', name: 'A', phone: '1', email: 'a@x', exec: 'E' }] },
    role: ROLES.find(item => item.id === 'admin') as Role,
    user: { email: 'Me@X.com', name: 'Me' }, notify, crm,
  })
  return { value, notify, docs }
}
const statusOf = (docs: Record<string, unknown>, no: string) => (RECORD_STORES.inventory.merge(docs.inventory as never) as unknown as Unit[]).find(u => u.unitNo === no)?.status

beforeEach(() => { vi.clearAllMocks(); transaction.bookUnitTransaction.mockResolvedValue('ok'); activity.createActivity.mockResolvedValue({ ok: true, data: {} }) })

describe('block callables', () => {
  it('relays success and error messages', async () => {
    client.blockUnit.mockResolvedValue({ ok: true, until: 1 })
    client.extendBlock.mockResolvedValue({ ok: false, error: 'No extensions left' })
    const { value, notify } = setup([unit('1')])
    await value.blockUnit('V-1', 'L1')
    expect(client.blockUnit).toHaveBeenCalledWith('V-1', 'L1')
    await value.extendBlock('V-1')
    expect(notify).toHaveBeenLastCalledWith('No extensions left')
    client.releaseBlock.mockResolvedValue({ ok: true })
    await value.releaseBlock('V-1')
    expect(notify).toHaveBeenLastCalledWith('Block released')
  })
})

describe('setStatus guards', () => {
  it('refuses a restricted villa', () => {
    const { value, notify, docs } = setup([unit('1', { restriction: { typeId: 'Lien', reason: 'r', by: 'a', at: 1 } })])
    value.setStatus('V-1', 'Not released')
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('restricted'))
    expect(statusOf(docs, '1')).toBe('Available')
  })
  it('refuses a villa blocked by someone else but not one blocked by me (case-insensitive)', () => {
    const other = setup([unit('1', { status: 'Hold', block: block('b@x.com') })])
    other.value.setStatus('V-1', 'Available')
    expect(other.notify).toHaveBeenCalledWith('This villa is blocked by Other')
    expect(statusOf(other.docs, '1')).toBe('Hold')
    const mine = setup([unit('1', { status: 'Hold', block: block('me@x.com') })])
    mine.value.setStatus('V-1', 'Available')
    expect(statusOf(mine.docs, '1')).toBe('Available')
  })
  it('does not let Hold be set by hand', () => {
    const { value, notify, docs } = setup([unit('1')])
    value.setStatus('V-1', 'Hold')
    expect(notify).toHaveBeenCalledWith('Use Block to hold a villa')
    expect(statusOf(docs, '1')).toBe('Available')
  })
  it('Hold follows the admin flag, not the name', () => {
    const lists = sanitizeLists({ unitStatuses: [{ id: 'Hold', label: 'Hold', active: true, blocked: false, bookable: true }] })
    const { value, notify, docs } = setup([unit('1')], { ...DEFAULT_CRM_SETTINGS, lists })
    value.setStatus('V-1', 'Hold')
    expect(notify).not.toHaveBeenCalled()
    expect(statusOf(docs, '1')).toBe('Hold')
  })
})

describe('bookUnit guards', () => {
  it('refuses restricted and other-blocked villas with a message', async () => {
    const a = setup([unit('1', { restriction: { typeId: 'Lien', reason: 'r', by: 'a', at: 1 } })])
    await a.value.bookUnit('V-1', 'L1')
    expect(a.notify).toHaveBeenCalledWith(expect.stringContaining('restricted'))
    const b = setup([unit('2', { status: 'Hold', block: block('b@x.com') })])
    await b.value.bookUnit('V-2', 'L1')
    expect(b.notify).toHaveBeenCalledWith('This villa is blocked by Other')
    expect(transaction.bookUnitTransaction).not.toHaveBeenCalled()
  })
  it('books a villa blocked by me', async () => {
    const { value } = setup([unit('3', { status: 'Hold', block: block('me@x.com') })])
    await value.bookUnit('V-3', 'L1')
    expect(transaction.bookUnitTransaction).toHaveBeenCalled()
  })
})

describe('clubPlots', () => {
  it('derives the id prefix from the units and the config from the first villa', () => {
    const { value, docs } = setup([unit('51', { id: 'X-9-51', config: 'Twin' }), unit('52', { id: 'X-9-52', config: 'Twin' })])
    value.clubPlots('X-9-51', 'X-9-52')
    const merged = (RECORD_STORES.inventory.merge(docs.inventory as never) as unknown as Unit[])[0]
    expect(merged).toMatchObject({ id: 'X-9-51-52', config: 'Twin', status: 'Available' })
  })
  it('refuses restricted villas', () => {
    const { value, notify } = setup([unit('51', { restriction: { typeId: 'x', reason: 'r', by: 'a', at: 1 } }), unit('52')])
    value.clubPlots('V-51', 'V-52')
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('restricted'))
  })
})

describe('costSheetSummary template', () => {
  const sheet = { bua: 3000, totalVillaCost: 100000, perSqft: 50, gstLegalTotal: 1000, grandTotal: 101000 } as CostSheet
  const preset = DEFAULT_TEMPLATES.find(t => t.id === COST_SHEET_TEMPLATE_ID)!
  it('the preset reproduces the built-in text', () => {
    expect(costSheetSummary(unit('51'), sheet, preset.body)).toBe(costSheetSummary(unit('51'), sheet))
  })
  it('an edited template wins', () => {
    expect(costSheetSummary(unit('51'), sheet, 'Villa {{unit}} total {{grand_total}}')).toBe('Villa 51 total ₹1,01,000')
  })
})
