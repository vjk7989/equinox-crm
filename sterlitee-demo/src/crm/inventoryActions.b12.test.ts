import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Documents } from '../auth/documents'
import { ROLES, type Role } from '../auth/roles'
import type { Unit, UnitBlock } from '../data'
import { RECORD_STORES } from '../data/records'
import { priceVilla, type CostSheet, type Rates } from './pricing'
import { DEFAULT_CRM_SETTINGS, type CrmSettings } from './crmSettings'
import { sanitizeLists } from '../../functions/src/crm/listsLib'
import { villaTypeDefaults, type VillaType } from '../../functions/src/crm/villaTypesLib'
import { unitPricingInput } from './unitPricing'

const activity = vi.hoisted(() => ({ createActivity: vi.fn() }))
vi.mock('../auth/leadActivities', () => activity)
const transaction = vi.hoisted(() => ({ bookUnitTransaction: vi.fn() }))
vi.mock('../data/crmCollections', () => transaction)
const client = vi.hoisted(() => ({ blockUnit: vi.fn(), extendBlock: vi.fn(), releaseBlock: vi.fn() }))
vi.mock('./unitControlsClient', () => client)
const callable = vi.hoisted(() => ({ invoke: vi.fn(), httpsCallable: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: callable.httpsCallable, getFunctions: vi.fn(() => ({})) }))
vi.mock('../firebase', () => ({ functions: {} }))

import { buildInventoryValue, costSheetSummary, whatsappShareUrl } from './inventoryActions'

const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 4, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [{ dimension: '30 X 50', plotArea: 1500 }], plc: [],
}
const unit = (unitNo: string, extra: Partial<Unit> & Record<string, unknown> = {}): Unit => ({
  id: `V-${unitNo}`, project: 'P', tower: '', floor: 0, unitNo, config: 'Villa', carpet: 0, sba: 0,
  facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra,
} as Unit)
// Real epoch ms on purpose: a records.ts clamp below today's time would make these holds look expired.
const HOUR = 3600000
const future = () => Date.now() + HOUR
const past = () => Date.now() - 1000
const block = (by: string | undefined, until = future(), byName: string | undefined = 'Other') => ({ ...(by === undefined ? {} : { by }), ...(byName === undefined ? {} : { byName }), at: Date.now() - HOUR, until, extensions: 0 }) as UnitBlock

function setup(units: Unit[], options: { crm?: CrmSettings; role?: string; email?: string } = {}) {
  const docs: Record<string, unknown> = { inventory: RECORD_STORES.inventory.fromRemote({ added: units }), deals: RECORD_STORES.deals.empty, rates: { rates: RATES } }
  const notify = vi.fn()
  const value = buildInventoryValue({
    documents: { ...docs } as unknown as Documents,
    updateDocument: vi.fn((id: string, mutation: (doc: unknown) => unknown) => { docs[id] = mutation(docs[id]) }) as never,
    store: { leads: [{ id: 'L1', name: 'A', phone: '1', email: 'a@x', exec: 'E' }] },
    role: ROLES.find(item => item.id === (options.role ?? 'admin')) as Role,
    user: { email: options.email ?? 'me@x.com', name: 'Me' }, notify, crm: options.crm ?? DEFAULT_CRM_SETTINGS,
  })
  const all = () => RECORD_STORES.inventory.merge(docs.inventory as never) as unknown as Unit[]
  return { value, notify, docs, all, statusOf: (no: string) => all().find(item => item.unitNo === no)?.status }
}
const withStatuses = (unitStatuses: unknown[]): CrmSettings => ({ ...DEFAULT_CRM_SETTINGS, lists: sanitizeLists({ unitStatuses }) })

beforeEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
  transaction.bookUnitTransaction.mockResolvedValue('ok')
  activity.createActivity.mockResolvedValue({ ok: true, data: {} })
})

describe('B1.2 block times survive the records layer (clamp gotcha)', () => {
  it('keeps a real epoch-ms until and at, so a live hold is not read as expired', () => {
    const until = Date.now() + 3 * 24 * HOUR
    const { all } = setup([unit('1', { status: 'Hold', block: block('b@x.com', until) })])
    expect(all()[0].block?.until).toBe(until)
  })
})

describe('B1.2 lock guards with real clock times', () => {
  it('allows the holder even when the stored email differs in case and spacing', async () => {
    const h = setup([unit('1', { status: 'Hold', block: block('  ME@X.COM ') })], { email: 'Me@x.com' })
    h.value.setStatus('V-1', 'Available')
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.statusOf('1')).toBe('Available')
    const b = setup([unit('2', { status: 'Hold', block: block('ME@X.COM') })])
    await b.value.bookUnit('V-2', 'L1')
    expect(transaction.bookUnitTransaction).toHaveBeenCalledTimes(1)
  })

  it('treats an expired block by someone else as free (setStatus and bookUnit)', async () => {
    const h = setup([unit('1', { status: 'Hold', block: block('b@x.com', past()) })])
    h.value.setStatus('V-1', 'Available')
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.statusOf('1')).toBe('Available')
    const b = setup([unit('2', { status: 'Hold', block: block('b@x.com', past()) })])
    await b.value.bookUnit('V-2', 'L1')
    expect(transaction.bookUnitTransaction).toHaveBeenCalledTimes(1)
  })

  it('refuses a live block by someone else with a real future until (both guards)', async () => {
    const h = setup([unit('1', { status: 'Hold', block: block('b@x.com') })])
    h.value.setStatus('V-1', 'Available')
    expect(h.notify).toHaveBeenCalledWith('This villa is blocked by Other')
    expect(h.statusOf('1')).toBe('Hold')
    await h.value.bookUnit('V-1', 'L1')
    expect(transaction.bookUnitTransaction).not.toHaveBeenCalled()
  })

  it('refuses a live block with no `by` (nobody can claim it), naming byName', async () => {
    const h = setup([unit('1', { status: 'Hold', block: block(undefined, future(), 'Ravi') })])
    h.value.setStatus('V-1', 'Available')
    expect(h.notify).toHaveBeenCalledWith('This villa is blocked by Ravi')
    expect(h.statusOf('1')).toBe('Hold')
    await h.value.bookUnit('V-1', 'L1')
    expect(transaction.bookUnitTransaction).not.toHaveBeenCalled()
  })

  it('a block with neither by nor byName still gives a clear message, never "undefined"', () => {
    const h = setup([unit('1', { status: 'Hold', block: { at: Date.now() - HOUR, until: future(), extensions: 0 } as never })])
    h.value.setStatus('V-1', 'Available')
    expect(h.notify).toHaveBeenCalledTimes(1)
    const message = h.notify.mock.calls[0][0] as string
    expect(message).toMatch(/blocked/i)
    expect(message).not.toMatch(/undefined|null/)
  })

  it('a user with an empty email cannot claim a block that has no `by`', () => {
    const h = setup([unit('1', { status: 'Hold', block: block(undefined, future(), 'Ravi') })], { email: '' })
    h.value.setStatus('V-1', 'Available')
    expect(h.statusOf('1')).toBe('Hold')
  })

  it('an admin is refused on a villa blocked by someone else, like the server rule', async () => {
    const h = setup([unit('1', { status: 'Hold', block: block('sales@x.com') })], { role: 'admin', email: 'admin@x.com' })
    h.value.setStatus('V-1', 'Not released')
    expect(h.notify).toHaveBeenCalledWith('This villa is blocked by Other')
    expect(h.statusOf('1')).toBe('Hold')
    await h.value.bookUnit('V-1', 'L1')
    expect(transaction.bookUnitTransaction).not.toHaveBeenCalled()
  })

  it('a restriction stored as {} still counts as restricted (server: restriction != null)', async () => {
    const h = setup([unit('1', { restriction: {} as never })])
    h.value.setStatus('V-1', 'Not released')
    expect(h.notify).toHaveBeenCalledWith(expect.stringContaining('restricted'))
    expect(h.statusOf('1')).toBe('Available')
    await h.value.bookUnit('V-1', 'L1')
    expect(transaction.bookUnitTransaction).not.toHaveBeenCalled()
  })

  it('a restriction stored as false is dropped by the records layer and the villa is free', () => {
    const h = setup([unit('1', { restriction: false as never })])
    h.value.setStatus('V-1', 'Not released')
    expect(h.notify).not.toHaveBeenCalled()
    expect(h.statusOf('1')).toBe('Not released')
  })
})

describe('B1.2 the blocked flag, not the Hold name', () => {
  it('a relabelled Hold is still refused by hand', () => {
    const crm = withStatuses([{ id: 'Hold', label: 'Reserved for VIP', active: true, blocked: true, bookable: true }])
    const h = setup([unit('1')], { crm })
    h.value.setStatus('V-1', 'Hold')
    expect(h.notify).toHaveBeenCalledWith('Use Block to hold a villa')
    expect(h.statusOf('1')).toBe('Available')
  })

  it('two statuses flagged blocked: neither can be set by hand', () => {
    const crm = withStatuses([{ id: 'c-reserved', label: 'Reserved', active: true, blocked: true, bookable: true }])
    expect(crm.lists.unitStatuses.filter(item => item.blocked).map(item => item.id).sort()).toEqual(['Hold', 'c-reserved'])
    const h = setup([unit('1')], { crm })
    h.value.setStatus('V-1', 'c-reserved')
    h.value.setStatus('V-1', 'Hold')
    expect(h.notify).toHaveBeenCalledTimes(2)
    expect(h.statusOf('1')).toBe('Available')
  })

  it('a villa already in a blocked status can be left on that same status (no-op refusal is not raised)', () => {
    const h = setup([unit('1', { status: 'Hold' })])
    h.value.setStatus('V-1', 'Hold')
    expect(h.notify).not.toHaveBeenCalledWith('Use Block to hold a villa')
  })
})

describe('B1.2 clubbing uses status flags and the unit id prefix', () => {
  const merged = (h: ReturnType<typeof setup>) => h.all().find(item => item.plot1)

  it('refuses to club while either villa has an active hold (order must not matter)', () => {
    const h = setup([unit('51'), unit('52', { status: 'Hold', block: block('me@x.com') })])
    h.value.clubPlots('V-51', 'V-52')
    expect(merged(h)).toBeUndefined()
    expect(h.notify).toHaveBeenCalledWith(expect.stringContaining('Release the hold'))
  })

  it('keeps a blocked status (no live block object) when only the second villa has it', () => {
    const h = setup([unit('51'), unit('52', { status: 'Hold' })])
    h.value.clubPlots('V-51', 'V-52')
    expect(merged(h)?.status).toBe('Hold')
  })

  it('keeps a custom blocked status when clubbing', () => {
    const crm = withStatuses([{ id: 'c-reserved', label: 'Reserved', active: true, blocked: true, bookable: true }])
    const h = setup([unit('51', { status: 'c-reserved' }), unit('52')], { crm })
    h.value.clubPlots('V-51', 'V-52')
    expect(merged(h)?.status).toBe('c-reserved')
  })

  it('uses the status flagged available, whatever its id', () => {
    const crm = withStatuses([
      { id: 'Available', label: 'Available', active: true, available: false, bookable: false },
      { id: 'c-openplot', label: 'Open', active: true, available: true, bookable: true },
    ])
    const h = setup([unit('51', { status: 'c-openplot' }), unit('52', { status: 'c-openplot' })], { crm })
    h.value.clubPlots('V-51', 'V-52')
    expect(merged(h)?.status).toBe('c-openplot')
  })

  it('no status flagged available: the clubbed villa still gets a status that exists in the list', () => {
    const crm = withStatuses([
      { id: 'Available', label: 'Available', active: true, available: false, bookable: true },
      { id: 'c-openplot', label: 'Open', active: true, available: false, bookable: true },
    ])
    expect(crm.lists.unitStatuses.some(item => item.available)).toBe(false)
    const h = setup([unit('51', { status: 'c-openplot' }), unit('52', { status: 'c-openplot' })], { crm })
    h.value.clubPlots('V-51', 'V-52')
    const status = merged(h)?.status
    expect(crm.lists.unitStatuses.map(item => item.id)).toContain(status)
  })

  it('ids that do not share a prefix: the prefix comes from the lower-numbered villa', () => {
    const h = setup([unit('52', { id: 'B-52' }), unit('51', { id: 'A-51' })])
    h.value.clubPlots('B-52', 'A-51')
    expect(merged(h)?.id).toBe('A-51-52')
    expect(h.all().map(item => item.id)).not.toContain('B-52')
  })

  it('an id that does not end with its unit number falls back to the U- prefix', () => {
    const h = setup([unit('51', { id: 'legacy-x' }), unit('52', { id: 'legacy-y' })])
    h.value.clubPlots('legacy-x', 'legacy-y')
    expect(merged(h)?.id).toBe('U-51-52')
  })

  it('a villa with no unit number is not clubbed into a nameless villa', () => {
    const h = setup([unit('', { id: 'V-blank' }), unit('52')])
    h.value.clubPlots('V-blank', 'V-52')
    expect(merged(h)?.unitNo ?? '').not.toMatch(/^ & |& $/)
  })

  it('refuses when the other villa is blocked by someone else (real clock)', () => {
    const h = setup([unit('51'), unit('52', { status: 'Hold', block: block('b@x.com') })])
    h.value.clubPlots('V-51', 'V-52')
    expect(h.notify).toHaveBeenCalledWith('This villa is blocked by Other')
    expect(merged(h)).toBeUndefined()
  })
})

describe('B1.2 block/extend/release go through the unitControl callable', () => {
  it('passes the lead id only when given, and relays until on success', async () => {
    client.blockUnit.mockResolvedValue({ ok: true, until: future() })
    client.extendBlock.mockResolvedValue({ ok: true, until: future() })
    const { value, notify } = setup([unit('1')])
    await value.blockUnit('V-1')
    expect(client.blockUnit).toHaveBeenCalledWith('V-1', undefined)
    expect(notify).toHaveBeenLastCalledWith('Villa blocked')
    await value.extendBlock('V-1')
    expect(client.extendBlock).toHaveBeenCalledWith('V-1')
    expect(notify).toHaveBeenLastCalledWith('Block extended')
  })

  it('surfaces the server message on a refused release', async () => {
    client.releaseBlock.mockResolvedValue({ ok: false, error: 'Only the holder or an admin can release this block' })
    const { value, notify } = setup([unit('1')])
    await value.releaseBlock('V-1')
    expect(notify).toHaveBeenLastCalledWith('Only the holder or an admin can release this block')
  })

  it('does not change the villa document locally (the server writes the block)', async () => {
    client.blockUnit.mockResolvedValue({ ok: true, until: future() })
    const h = setup([unit('1')])
    await h.value.blockUnit('V-1', 'L1')
    expect(h.statusOf('1')).toBe('Available')
    expect(h.all()[0].block).toBeUndefined()
  })
})

describe('B1.2 unitControlsClient error mapping', () => {
  type Client = typeof import('./unitControlsClient')
  const load = () => vi.importActual<Client>('./unitControlsClient')
  const fails = (error: unknown) => callable.httpsCallable.mockReturnValue(vi.fn().mockRejectedValue(error))

  it('calls the unitControl callable with the action, unit and optional lead', async () => {
    const invoke = vi.fn().mockResolvedValue({ data: { until: 123 } })
    callable.httpsCallable.mockReturnValue(invoke)
    const real = await load()
    expect(await real.blockUnit('V-1', 'L1')).toEqual({ ok: true, until: 123 })
    expect(callable.httpsCallable).toHaveBeenCalledWith(expect.anything(), 'unitControl')
    expect(invoke).toHaveBeenLastCalledWith({ action: 'block', unitId: 'V-1', leadId: 'L1' })
    await real.blockUnit('V-1')
    expect(invoke).toHaveBeenLastCalledWith({ action: 'block', unitId: 'V-1' })
    await real.extendBlock('V-1')
    expect(invoke).toHaveBeenLastCalledWith({ action: 'extend', unitId: 'V-1' })
    await real.releaseBlock('V-1')
    expect(invoke).toHaveBeenLastCalledWith({ action: 'release', unitId: 'V-1' })
  })

  it('a null response body is still ok', async () => {
    callable.httpsCallable.mockReturnValue(vi.fn().mockResolvedValue({ data: null }))
    expect(await (await load()).releaseBlock('V-1')).toEqual({ ok: true, until: undefined })
  })

  it('surfaces the server failed-precondition message', async () => {
    fails({ code: 'functions/failed-precondition', message: 'This villa is already blocked by Ravi' })
    expect(await (await load()).blockUnit('V-1')).toEqual({ ok: false, error: 'This villa is already blocked by Ravi' })
  })

  it('permission-denied becomes Not permitted', async () => {
    fails({ code: 'functions/permission-denied', message: 'PERMISSION_DENIED raw' })
    expect(await (await load()).extendBlock('V-1')).toEqual({ ok: false, error: 'Not permitted' })
  })

  it('a plain network failure gives a friendly message and does not throw', async () => {
    fails(new TypeError('Failed to fetch'))
    await expect((await load()).blockUnit('V-1')).resolves.toEqual({ ok: false, error: 'Request failed. Try again.' })
  })

  it('a thrown non-object (string/undefined) does not crash', async () => {
    fails(undefined)
    await expect((await load()).blockUnit('V-1')).resolves.toEqual({ ok: false, error: 'Request failed. Try again.' })
    fails('boom')
    await expect((await load()).blockUnit('V-1')).resolves.toEqual({ ok: false, error: 'Request failed. Try again.' })
  })

  // The Firebase SDK reports a dropped connection as code functions/internal with message 'internal'.
  it('the SDK network error (functions/internal, message "internal") is shown as a friendly message, not "internal"', async () => {
    fails({ code: 'functions/internal', message: 'internal' })
    const result = await (await load()).blockUnit('V-1')
    expect(result.ok).toBe(false)
    expect(result.ok ? '' : result.error).not.toMatch(/^internal$/i)
  })

  it('a timeout (functions/deadline-exceeded) is shown as a friendly message, not the raw code', async () => {
    fails({ code: 'functions/deadline-exceeded', message: 'deadline-exceeded' })
    const result = await (await load()).blockUnit('V-1')
    expect(result.ok ? '' : result.error).not.toBe('deadline-exceeded')
  })
})

describe('B1.2 WhatsApp summary template', () => {
  const sheet = { bua: 3000, totalVillaCost: 100000, perSqft: 50, gstLegalTotal: 1000, grandTotal: 101000 } as CostSheet

  it('an empty template body falls back to the built-in text', () => {
    expect(costSheetSummary(unit('51'), sheet, '')).toBe(costSheetSummary(unit('51'), sheet))
  })

  it('a whitespace-only template body falls back to the built-in text', () => {
    expect(costSheetSummary(unit('51'), sheet, '  \n\t ')).toBe(costSheetSummary(unit('51'), sheet))
  })

  it('leaves unknown placeholders as written', () => {
    expect(costSheetSummary(unit('51'), sheet, 'Villa {{unit}} {{not_a_field}} {{ also_unknown }}')).toBe('Villa 51 {{not_a_field}} {{ also_unknown }}')
  })

  it('object-prototype names are unknown placeholders, not code text', () => {
    const out = costSheetSummary(unit('51'), sheet, 'A {{constructor}} B {{toString}} C {{__proto__}}')
    expect(out).toBe('A {{constructor}} B {{toString}} C {{__proto__}}')
  })

  it('a missing value leaves tidy text, without "undefined"', () => {
    const out = costSheetSummary(unit('51', { facing: '' }), sheet, 'Villa {{unit}} , facing {{facing}} .')
    expect(out).toBe('Villa 51, facing.')
  })

  it('a facing missing from an old record is blank, never the word undefined', () => {
    const out = costSheetSummary(unit('51', { facing: undefined as unknown as string }), sheet, 'Facing: {{facing}}')
    expect(out).not.toContain('undefined')
  })

  it('HTML, markdown and $-patterns in values are passed through verbatim (plain text for WhatsApp)', () => {
    const project = '<b>Regal</b> *Park* _x_ $& $1'
    const out = costSheetSummary(unit('51', { project }), sheet, '{{project}} / {{unit}}')
    expect(out).toBe(`${project} / 51`)
    expect(decodeURIComponent(whatsappShareUrl(out).split('?text=')[1])).toBe(out)
  })

  it('the cost sheet page passes the admin template (tpl-wa-cost-sheet) to the summary', () => {
    const page = readFileSync(fileURLToPath(new URL('../pages/UnitCostSheet.tsx', import.meta.url)), 'utf8')
    expect(page).toMatch(/costSheetSummary\(\s*unit\s*,\s*sheet\s*,[^)]/)
  })
})

describe('B1.2 pricing goes through unitPricingInput with the villa type', () => {
  const TYPE: VillaType = { id: 'c-typea', label: 'Type A', config: 'Villa', bua: 0, carpet: 0, specs: [], floorPlans: [], priceBasis: { baseRate: 20000 }, active: true }
  const priceOf = (h: ReturnType<typeof setup>, id: string) => h.value.bookableUnits.find(item => item.id === id)?.price
  const plain = priceVilla(unitPricingInput(unit('1')), RATES)!.totalVillaCost

  it('the source no longer defines its own pricing input mapping', () => {
    const source = readFileSync(fileURLToPath(new URL('./inventoryActions.ts', import.meta.url)), 'utf8')
    expect(source).toContain('unitPricingInput(')
    expect(source).not.toMatch(/plotArea:\s*unit\.plotArea/)
  })

  it('an active type changes the price (sanity for the cases below)', () => {
    const h = setup([unit('1', { villaTypeId: 'c-typea' })], { crm: { ...DEFAULT_CRM_SETTINGS, villaTypes: [TYPE] } })
    const expected = priceVilla(unitPricingInput(unit('1'), villaTypeDefaults(TYPE)), RATES)!.totalVillaCost
    expect(priceOf(h, 'V-1')).toBe(expected)
    expect(expected).not.toBe(plain)
  })

  it('a villaTypeId pointing to an unknown type prices like a villa with no type', () => {
    const h = setup([unit('1', { villaTypeId: 'c-gone' })], { crm: { ...DEFAULT_CRM_SETTINGS, villaTypes: [TYPE] } })
    expect(priceOf(h, 'V-1')).toBe(plain)
  })

  it('an inactive type still prices its existing villas with its defaults (observed behaviour)', () => {
    const h = setup([unit('1', { villaTypeId: 'c-typea' })], { crm: { ...DEFAULT_CRM_SETTINGS, villaTypes: [{ ...TYPE, active: false }] } })
    expect(priceOf(h, 'V-1')).toBe(priceVilla(unitPricingInput(unit('1'), villaTypeDefaults(TYPE)), RATES)!.totalVillaCost)
  })

  it('bookUnit books an unknown-type villa at the untyped price', async () => {
    const h = setup([unit('1', { villaTypeId: 'c-gone' })])
    await h.value.bookUnit('V-1', 'L1')
    expect(transaction.bookUnitTransaction).toHaveBeenCalledWith(expect.objectContaining({ deal: expect.objectContaining({ value: plain }) }))
  })
})
