import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Documents } from '../auth/documents'
import { ROLES, type Role } from '../auth/roles'
import type { Unit } from '../data'
import { RECORD_STORES, type RecordsDoc } from '../data/records'
import type { CostSheet, Rates } from './pricing'
import { priceVilla } from './pricing'

const activity = vi.hoisted(() => ({ createActivity: vi.fn() }))
vi.mock('../auth/leadActivities', () => activity)
const transaction = vi.hoisted(() => ({ bookUnitTransaction: vi.fn() }))
vi.mock('../data/crmCollections', () => transaction)

import { buildInventoryValue, costSheetSummary, whatsappShareUrl } from './inventoryActions'
import { sanitizeCrmSettings, type CrmSettings } from './crmSettings'

// Made-up rates; the real price list never lives in the repo.
const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 4, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [],
}
const UNITS = RECORD_STORES.inventory
const DEALS = RECORD_STORES.deals
const unit = (unitNo: string, extra: Partial<Unit> = {}): Unit => ({
  id: `U-RP-${unitNo}`, project: 'Sterlitee Regal Park', tower: '', floor: 0, unitNo, config: 'Villa', carpet: 0, sba: 0,
  facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra,
})
const LEAD = { id: 'L1', name: 'Asha Rao', phone: '9876543210', email: 'asha@example.com', exec: 'Ravi', status: 'sm-negotiation' }
const role = (id: string) => ROLES.find(item => item.id === id) as Role

type Harness = ReturnType<typeof setup>
function setup(options: { role?: string; units?: Unit[]; rates?: Rates | null; server?: (docs: Record<string, unknown>) => void; crm?: CrmSettings } = {}) {
  const docs: Record<string, unknown> = {
    inventory: UNITS.fromRemote({ added: options.units ?? [unit('51'), unit('52'), unit('9'), unit('10')] }),
    deals: DEALS.empty,
    rates: { rates: options.rates === undefined ? RATES : options.rates },
  }
  const snapshot = { ...docs } as unknown as Documents
  // Lets a test change the stored state after the UI built its value, like another admin's concurrent edit.
  options.server?.(docs)
  const updateDocument = vi.fn((id: string, mutation: (doc: unknown) => unknown) => { docs[id] = mutation(docs[id]) })
  const notify = vi.fn()
  // Stands in for the Firestore transaction: it applies the booking to the harness documents unless the unit is no longer bookable.
  transaction.bookUnitTransaction.mockImplementation(async (input: { unitId: string; bookable: string[]; unitPatch: Record<string, unknown>; deal: Record<string, unknown> }) => {
    const current = (UNITS.merge(docs.inventory as RecordsDoc) as unknown as Unit[]).find(item => item.id === input.unitId)
    if (!current || !input.bookable.includes(current.status)) return 'lost' as const
    docs.inventory = UNITS.patch(docs.inventory as RecordsDoc, input.unitId, input.unitPatch)
    docs.deals = DEALS.add(docs.deals as RecordsDoc, input.deal)
    return 'booked' as const
  })
  const value = buildInventoryValue({
    documents: snapshot,
    updateDocument: updateDocument as never,
    store: { leads: [LEAD] },
    role: role(options.role ?? 'admin'),
    user: { email: 'boss@sterlitee.com', name: 'Boss' },
    notify,
    ...(options.crm ? { crm: options.crm } : {}),
  })
  const units = () => UNITS.merge(docs.inventory as RecordsDoc) as unknown as Unit[]
  const deals = () => DEALS.merge(docs.deals as RecordsDoc) as unknown as Array<Record<string, unknown>>
  return { value, docs, updateDocument, notify, units, deals }
}
const unitIn = (harness: Harness, id: string) => harness.units().find(item => item.id === id)

beforeEach(() => {
  vi.clearAllMocks()
  activity.createActivity.mockResolvedValue({ ok: true, data: {} })
})

describe('costSheetSummary / whatsappShareUrl (INV-7)', () => {
  const sheet = { bua: 3282.4, totalVillaCost: 42932480, perSqft: 13080, gstLegalTotal: 1165986, grandTotal: 44727374 } as CostSheet

  it('formats amounts in Indian digit grouping with ₹', () => {
    expect(costSheetSummary(unit('51 & 52', { plotArea: 2984 }), sheet).split('\n')).toEqual([
      'Sterlitee Regal Park - Villa 51 & 52',
      'Villa area: 2984 sq ft | Facing: East | Built-up: 3282.4 sq ft',
      'Total villa cost: ₹4,29,32,480 (₹13,080 per sq ft)',
      'GST and legal: ₹11,65,986',
      'Grand total: ₹4,47,27,374',
    ])
  })

  it('groups small and lakh amounts correctly', () => {
    const lines = costSheetSummary(unit('1'), { ...sheet, totalVillaCost: 100000, perSqft: 999, gstLegalTotal: 1000, grandTotal: 10000000 }).split('\n')
    expect(lines[2]).toBe('Total villa cost: ₹1,00,000 (₹999 per sq ft)')
    expect(lines[3]).toBe('GST and legal: ₹1,000')
    expect(lines[4]).toBe('Grand total: ₹1,00,00,000')
  })

  it('whatsappShareUrl encodes the whole text for wa.me', () => {
    const text = 'Villa 51 & 52\nTotal: ₹4,29,32,480 #1 ?ok=yes'
    const url = whatsappShareUrl(text)
    expect(url.startsWith('https://wa.me/?text=')).toBe(true)
    const query = url.slice('https://wa.me/?text='.length)
    expect(query).not.toMatch(/[\s&#?=₹\n]/)
    expect(decodeURIComponent(query)).toBe(text)
  })

  it('whatsappShareUrl handles empty text', () => {
    expect(whatsappShareUrl('')).toBe('https://wa.me/?text=')
  })
})

describe('bookUnit (INV-7)', () => {
  it.each(['admin', 'manager'])('%s books an Available unit: unit Booked, Token Paid deal at total villa cost, lead Sold', async roleId => {
    const harness = setup({ role: roleId })
    const sheet = priceVilla({ plotArea: 1500, facing: 'East' }, RATES)
    await harness.value.bookUnit('U-RP-51', 'L1')
    expect(unitIn(harness, 'U-RP-51')).toMatchObject({ status: 'Booked', leadId: 'L1', dealId: 'D-U-RP-51-L1' })
    expect(harness.deals()).toEqual([expect.objectContaining({
      id: 'D-U-RP-51-L1', unit: 'Villa 51', unitId: 'U-RP-51', customer: 'Asha Rao', phone: '9876543210', email: 'asha@example.com',
      value: sheet?.totalVillaCost, exec: 'Ravi', stage: 'Token Paid', project: 'Sterlitee Regal Park',
    })])
    expect(harness.deals()[0].value).not.toBe(sheet?.grandTotal)
    expect(transaction.bookUnitTransaction).toHaveBeenCalledWith(expect.objectContaining({ unitId: 'U-RP-51', leadId: 'L1', dealId: 'D-U-RP-51-L1', leadPatch: { status: 'sm-sold' }, unitPatch: { status: 'Booked', leadId: 'L1', dealId: 'D-U-RP-51-L1' } }))
    expect(activity.createActivity).toHaveBeenCalledWith(expect.objectContaining({ leadId: 'L1', kind: 'system', authorEmail: 'boss@sterlitee.com' }))
  })

  it('books a unit on Hold', async () => {
    const harness = setup({ units: [unit('51', { status: 'Hold' })] })
    await harness.value.bookUnit('U-RP-51', 'L1')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Booked')
  })

  it('uses a deterministic deal id per unit and lead', async () => {
    const first = setup()
    await first.value.bookUnit('U-RP-51', 'L1')
    const second = setup()
    await second.value.bookUnit('U-RP-51', 'L1')
    expect(first.deals()[0].id).toBe(second.deals()[0].id)
  })

  const refused = (harness: Harness) => {
    expect(harness.updateDocument).not.toHaveBeenCalled()
    expect(transaction.bookUnitTransaction).not.toHaveBeenCalled()
    expect(activity.createActivity).not.toHaveBeenCalled()
  }

  it.each(['Booked', 'Sold', 'Not released'])('refuses a %s unit', async status => {
    const harness = setup({ units: [unit('51', { status })] })
    await harness.value.bookUnit('U-RP-51', 'L1')
    refused(harness)
  })

  it.each(['executive', 'accounts'])('refuses %s', async roleId => {
    const harness = setup({ role: roleId })
    await harness.value.bookUnit('U-RP-51', 'L1')
    refused(harness)
  })

  it('refuses when rates are not set', async () => {
    const harness = setup({ rates: null })
    await harness.value.bookUnit('U-RP-51', 'L1')
    refused(harness)
  })

  it('refuses when there is no cost sheet (no built-up area)', async () => {
    const harness = setup({ units: [unit('51', { plotArea: 0 })] })
    await harness.value.bookUnit('U-RP-51', 'L1')
    refused(harness)
  })

  it('refuses an unknown unit or lead', async () => {
    const harness = setup()
    await harness.value.bookUnit('U-RP-404', 'L1')
    await harness.value.bookUnit('U-RP-51', 'L404')
    refused(harness)
  })

  // Two managers booking the same villa: the stored unit is re-checked inside the mutation, so the second
  // booking must not leave a second deal or mark a second lead Sold.
  it('a unit booked by someone else in the meantime creates no deal and leaves the lead alone', async () => {
    const harness = setup({
      server: docs => { docs.inventory = UNITS.patch(docs.inventory as RecordsDoc, 'U-RP-51', { status: 'Booked', leadId: 'L-OTHER' }) },
    })
    await harness.value.bookUnit('U-RP-51', 'L1')
    expect(unitIn(harness, 'U-RP-51')).toMatchObject({ status: 'Booked', leadId: 'L-OTHER' })
    expect(harness.deals()).toEqual([])
    expect(activity.createActivity).not.toHaveBeenCalled()
    expect(harness.notify).toHaveBeenCalledWith('This villa was just booked by someone else')
  })

  it('a rejected transaction reaches the caller and creates nothing', async () => {
    const harness = setup()
    transaction.bookUnitTransaction.mockRejectedValueOnce(new Error('offline'))
    await expect(harness.value.bookUnit('U-RP-51', 'L1')).rejects.toThrow('offline')
    expect(harness.deals()).toEqual([])
    expect(activity.createActivity).not.toHaveBeenCalled()
  })

  it('reports a failed timeline note', async () => {
    activity.createActivity.mockResolvedValue({ ok: false, error: 'x', unavailable: false })
    const harness = setup()
    await harness.value.bookUnit('U-RP-51', 'L1')
    await vi.waitFor(() => expect(harness.notify).toHaveBeenCalledWith("Couldn't add the booking note to the timeline"))
  })
})

describe('clubPlots (INV-7)', () => {
  it('merges two single plots into U-RP-a-b with summed area and removes the originals', () => {
    const harness = setup({ units: [unit('51', { facing: 'East', plotArea: 1492 }), unit('52', { facing: 'West', plotArea: 1490 })] })
    harness.value.clubPlots('U-RP-52', 'U-RP-51')
    expect(harness.units()).toEqual([expect.objectContaining({
      id: 'U-RP-51-52', unitNo: '51 & 52', config: 'Villa', plotArea: 2982, facing: 'East', plot1: '51', plot2: '52', status: 'Available', buaOverride: 0, price: 0, rate: 0,
    })])
    expect(harness.notify).toHaveBeenCalledWith('Clubbed villas 51 & 52')
  })

  it('orders plot numbers numerically', () => {
    const harness = setup()
    harness.value.clubPlots('U-RP-10', 'U-RP-9')
    expect(unitIn(harness, 'U-RP-9-10')?.unitNo).toBe('9 & 10')
  })

  it('keeps Hold when either plot was on Hold', () => {
    const one = setup({ units: [unit('51', { status: 'Hold' }), unit('52')] })
    one.value.clubPlots('U-RP-51', 'U-RP-52')
    expect(unitIn(one, 'U-RP-51-52')?.status).toBe('Hold')
    const both = setup({ units: [unit('51', { status: 'Hold' }), unit('52', { status: 'Hold' })] })
    both.value.clubPlots('U-RP-52', 'U-RP-51')
    expect(unitIn(both, 'U-RP-51-52')?.status).toBe('Hold')
  })

  it('stays Available when neither plot was on Hold', () => {
    const harness = setup()
    harness.value.clubPlots('U-RP-51', 'U-RP-52')
    expect(unitIn(harness, 'U-RP-51-52')?.status).toBe('Available')
  })

  it.each([
    ['a manager', { role: 'manager' }, 'U-RP-51', 'U-RP-52'],
    ['the same plot twice', {}, 'U-RP-51', 'U-RP-51'],
    ['an unknown plot', {}, 'U-RP-51', 'U-RP-404'],
    ['a booked plot', { units: [unit('51', { status: 'Booked' }), unit('52')] }, 'U-RP-51', 'U-RP-52'],
    ['a sold plot', { units: [unit('51'), unit('52', { status: 'Sold' })] }, 'U-RP-51', 'U-RP-52'],
    ['a not-released plot', { units: [unit('51', { status: 'Not released' }), unit('52')] }, 'U-RP-51', 'U-RP-52'],
    ['an already clubbed unit', { units: [unit('51-52', { plot1: '51', plot2: '52' }), unit('53')] }, 'U-RP-51-52', 'U-RP-53'],
  ])('refuses %s', (_label, options, first, second) => {
    const harness = setup(options)
    harness.value.clubPlots(first, second)
    expect(harness.updateDocument).not.toHaveBeenCalled()
  })

  it('leaves the stored inventory alone when a plot was booked in the meantime', () => {
    const harness = setup({ server: docs => { docs.inventory = UNITS.patch(docs.inventory as RecordsDoc, 'U-RP-52', { status: 'Booked' }) } })
    harness.value.clubPlots('U-RP-51', 'U-RP-52')
    expect(unitIn(harness, 'U-RP-51')).toBeDefined()
    expect(unitIn(harness, 'U-RP-52')?.status).toBe('Booked')
    expect(unitIn(harness, 'U-RP-51-52')).toBeUndefined()
  })
})

describe('locked statuses and the villa picker (#18)', () => {
  it.each(['admin', 'manager', 'executive'])('%s cannot set a locked status by hand', roleId => {
    for (const status of ['Booked', 'Sold']) {
      const harness = setup({ role: roleId })
      harness.value.setStatus('U-RP-51', status)
      expect(unitIn(harness, 'U-RP-51')?.status).toBe('Available')
    }
  })

  it('a custom locked status cannot be set by hand either', () => {
    const settings = sanitizeCrmSettings({ lists: { unitStatuses: [{ id: 'c-regd', label: 'Registered', locked: true }] } })
    const harness = setup({ crm: settings })
    harness.value.setStatus('U-RP-51', 'c-regd')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Available')
    expect(harness.notify).toHaveBeenCalled()
  })

  it('release stays gated: leaving a locked status still needs release permission', () => {
    const harness = setup({ role: 'manager', units: [unit('51', { status: 'Sold' })] })
    harness.value.setStatus('U-RP-51', 'Available')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Sold')
  })

  it('bookableUnits lists only bookable villas with the rate-card total villa cost', () => {
    const harness = setup({ units: [unit('51'), unit('52', { status: 'Sold' }), unit('9', { status: 'Hold' }), unit('10', { status: 'Not released' })] })
    expect(harness.value.bookableUnits.map(item => item.id).sort()).toEqual(['U-RP-51', 'U-RP-9'])
    expect(harness.value.bookableUnits.find(item => item.id === 'U-RP-51')?.price).toBe(priceVilla({ plotArea: 1500, facing: 'East', dimension: undefined, buaOverride: 0 } as never, RATES)?.totalVillaCost)
  })

  it('bookableUnits is empty without a rate card', () => {
    expect(setup({ rates: null }).value.bookableUnits).toEqual([])
  })
})

describe('setStatus / patchPricing / saveRates (INV-7)', () => {
  it.each(['admin', 'manager', 'executive'])('%s can set Not released and Available but not Hold (Hold is a block)', roleId => {
    const held = setup({ role: roleId })
    held.value.setStatus('U-RP-51', 'Hold')
    expect(unitIn(held, 'U-RP-51')?.status).toBe('Available')
    for (const status of ['Not released', 'Available']) {
      const harness = setup({ role: roleId })
      harness.value.setStatus('U-RP-51', status)
      expect(unitIn(harness, 'U-RP-51')?.status).toBe(status)
    }
  })

  it('refuses Booked (booking has its own flow) and unknown statuses', () => {
    const harness = setup()
    harness.value.setStatus('U-RP-51', 'Booked')
    harness.value.setStatus('U-RP-51', 'Blocked')
    harness.value.setStatus('U-RP-51', '')
    expect(harness.updateDocument).not.toHaveBeenCalled()
  })

  it.each(['Booked', 'Sold'])('only an admin can move a %s villa to another status', from => {
    for (const roleId of ['manager', 'executive']) {
      const harness = setup({ role: roleId, units: [unit('51', { status: from, leadId: 'L1', dealId: 'D-1' })] })
      harness.value.setStatus('U-RP-51', 'Available')
      expect(harness.updateDocument).not.toHaveBeenCalled()
      expect(unitIn(harness, 'U-RP-51')?.status).toBe(from)
      expect(harness.notify).toHaveBeenCalledWith('Only an admin can release a booked or sold villa')
    }
    const admin = setup({ units: [unit('51', { status: from })] })
    admin.value.setStatus('U-RP-51', 'Available')
    expect(unitIn(admin, 'U-RP-51')?.status).toBe('Available')
  })

  it('a manager cannot move a Booked villa to Sold either (leaving Booked is admin-only)', () => {
    const harness = setup({ role: 'manager', units: [unit('51', { status: 'Booked' })] })
    harness.value.setStatus('U-RP-51', 'Sold')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Booked')
  })

  it('a non-admin re-selecting the current Sold status is not refused', () => {
    const harness = setup({ role: 'executive', units: [unit('51', { status: 'Sold' })] })
    harness.value.setStatus('U-RP-51', 'Sold')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Sold')
    expect(harness.notify).not.toHaveBeenCalled()
  })

  // The UI's copy can be stale: a villa booked by someone else meanwhile must not be released by a non-admin.
  it('a non-admin with a stale view cannot overwrite a villa that was booked in the meantime', () => {
    const harness = setup({ role: 'executive', server: docs => { docs.inventory = UNITS.patch(docs.inventory as RecordsDoc, 'U-RP-51', { status: 'Booked', leadId: 'L-OTHER' }) } })
    harness.value.setStatus('U-RP-51', 'Hold')
    expect(unitIn(harness, 'U-RP-51')).toMatchObject({ status: 'Booked', leadId: 'L-OTHER' })
  })

  it('accounts cannot change status', () => {
    const harness = setup({ role: 'accounts' })
    harness.value.setStatus('U-RP-51', 'Hold')
    expect(harness.updateDocument).not.toHaveBeenCalled()
  })

  it('only admin can patch pricing inputs', () => {
    const manager = setup({ role: 'manager' })
    manager.value.patchPricing('U-RP-51', { buaOverride: 3200 })
    expect(manager.updateDocument).not.toHaveBeenCalled()
    const admin = setup()
    admin.value.patchPricing('U-RP-51', { buaOverride: 3200, plc: 'Corner Site' })
    expect(unitIn(admin, 'U-RP-51')).toMatchObject({ buaOverride: 3200, plc: 'Corner Site' })
  })

  it('saveRates stores sanitised rates for an admin', () => {
    const harness = setup({ rates: null })
    expect(harness.value.saveRates(RATES)).toBe(true)
    expect(harness.docs.rates).toEqual({ rates: RATES })
  })

  it('saveRates refuses invalid rates with a message', () => {
    const harness = setup()
    expect(harness.value.saveRates({ ...RATES, gstConstruction: 1 })).toBe(false)
    expect(harness.updateDocument).not.toHaveBeenCalled()
    expect(harness.notify).toHaveBeenCalledWith('Rates are invalid: check every figure')
  })

  it.each(['manager', 'executive', 'accounts'])('saveRates refuses %s', roleId => {
    const harness = setup({ role: roleId })
    expect(harness.value.saveRates(RATES)).toBe(false)
    expect(harness.updateDocument).not.toHaveBeenCalled()
    expect(harness.notify).toHaveBeenCalledWith('Only an admin can change rates')
  })

  it('exposes role flags', () => {
    expect(setup({ role: 'executive' }).value).toMatchObject({ canChangeStatus: true, canEditPricing: false, canBook: false })
    expect(setup({ role: 'manager' }).value).toMatchObject({ canChangeStatus: true, canEditPricing: false, canBook: true })
    expect(setup().value).toMatchObject({ canChangeStatus: true, canEditPricing: true, canBook: true })
  })
})

describe('custom unit statuses and permissions (T15)', () => {
  const crm = (raw: Record<string, unknown>) => sanitizeCrmSettings(raw)

  it('a custom bookable status can be booked', () => {
    const settings = crm({ lists: { unitStatuses: [{ id: 'c-reserve', label: 'Reserved', bookable: true }] } })
    const harness = setup({ crm: settings, units: [unit('51', { status: 'c-reserve' as Unit['status'] })] })
    harness.value.bookUnit('U-RP-51', 'L1')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Booked')
    expect(harness.deals()).toHaveLength(1)
  })

  it('Hold made non-bookable can no longer be booked', () => {
    const settings = crm({ lists: { unitStatuses: [{ id: 'Hold', label: 'Hold', bookable: false }] } })
    const harness = setup({ crm: settings, units: [unit('51', { status: 'Hold' })] })
    harness.value.bookUnit('U-RP-51', 'L1')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Hold')
    expect(harness.deals()).toEqual([])
  })

  it('a booked unit creates its deal in the configured booking stage', () => {
    const settings = crm({ lists: { dealStages: [{ id: 'c-blocking', label: 'Blocking amount' }], bookingStage: 'c-blocking' } })
    const harness = setup({ crm: settings })
    harness.value.bookUnit('U-RP-51', 'L1')
    expect(harness.deals()[0]?.stage).toBe('c-blocking')
  })

  it('a custom locked status needs release permission to leave it', () => {
    const settings = crm({ lists: { unitStatuses: [{ id: 'c-regd', label: 'Registered', locked: true }] } })
    const manager = setup({ crm: settings, role: 'manager', units: [unit('51', { status: 'c-regd' as Unit['status'] })] })
    manager.value.setStatus('U-RP-51', 'Available')
    expect(unitIn(manager, 'U-RP-51')?.status).toBe('c-regd')
    expect(manager.notify).toHaveBeenCalledWith('Only an admin can release a booked or sold villa')
  })

  it("releaseRoles ['manager'] lets a manager release a Sold villa; the executive is still refused with the permission message", () => {
    const settings = crm({ permissions: { releaseRoles: ['manager'] } })
    const manager = setup({ crm: settings, role: 'manager', units: [unit('51', { status: 'Sold' })] })
    manager.value.setStatus('U-RP-51', 'Available')
    expect(unitIn(manager, 'U-RP-51')?.status).toBe('Available')
    const exec = setup({ crm: settings, role: 'executive', units: [unit('51', { status: 'Sold' })] })
    exec.value.setStatus('U-RP-51', 'Available')
    expect(unitIn(exec, 'U-RP-51')?.status).toBe('Sold')
    expect(exec.notify).toHaveBeenCalledWith('You do not have permission to release a booked or sold villa')
  })

  it('Booked is still never set by hand, even when renamed', () => {
    const settings = crm({ lists: { unitStatuses: [{ id: 'Booked', label: 'Token received' }] } })
    const harness = setup({ crm: settings })
    harness.value.setStatus('U-RP-51', 'Booked')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Available')
  })

  it('a status the list does not know is refused; a custom one it knows is accepted', () => {
    const settings = crm({ lists: { unitStatuses: [{ id: 'c-blocked', label: 'Blocked' }] } })
    const harness = setup({ crm: settings })
    harness.value.setStatus('U-RP-51', 'c-unknown')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Available')
    harness.value.setStatus('U-RP-51', 'c-blocked')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('c-blocked')
  })

  it('unitStatusRoles [] takes status changes away from manager and executive', () => {
    const settings = crm({ permissions: { unitStatusRoles: [] } })
    const harness = setup({ crm: settings, role: 'executive' })
    harness.value.setStatus('U-RP-51', 'Hold')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Available')
  })

  it("bookingRoles ['executive'] lets an executive book", () => {
    const harness = setup({ crm: crm({ permissions: { bookingRoles: ['executive'] } }), role: 'executive' })
    harness.value.bookUnit('U-RP-51', 'L1')
    expect(unitIn(harness, 'U-RP-51')?.status).toBe('Booked')
  })

  it('no crm settings = the built-in rules (same as passing the defaults)', () => {
    const plain = setup({ role: 'manager', units: [unit('51', { status: 'Sold' })] })
    const defaults = setup({ role: 'manager', units: [unit('51', { status: 'Sold' })], crm: crm({}) })
    plain.value.setStatus('U-RP-51', 'Available')
    defaults.value.setStatus('U-RP-51', 'Available')
    expect(unitIn(plain, 'U-RP-51')?.status).toBe('Sold')
    expect(unitIn(defaults, 'U-RP-51')?.status).toBe('Sold')
  })
})
