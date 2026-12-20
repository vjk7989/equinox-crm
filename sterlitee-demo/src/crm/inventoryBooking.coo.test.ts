import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Documents } from '../auth/documents'
import { ROLES, type Role } from '../auth/roles'
import type { Unit } from '../data'
import { RECORD_STORES, type RecordsDoc } from '../data/records'
import type { Rates } from './pricing'

const activity = vi.hoisted(() => ({ createActivity: vi.fn() }))
vi.mock('../auth/leadActivities', () => activity)

import { buildInventoryValue } from './inventoryActions'
import { sanitizeCrmSettings, type CrmSettings } from './crmSettings'

// A4: bookableUnits, locked statuses, release permission, RecordPage convert/delete.
const RATES: Rates = {
  baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150,
  gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 4, maintenanceMonths: 24,
  corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2,
  far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }],
  sizes: [{ dimension: '30 X 50', plotArea: 1500 }],
  plc: [],
}
const UNITS = RECORD_STORES.inventory
const unit = (unitNo: string, extra: Partial<Unit> = {}): Unit => ({
  id: `U-RP-${unitNo}`, project: 'Sterlitee Regal Park', tower: '', floor: 0, unitNo, config: 'Villa', carpet: 0, sba: 0,
  facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra,
})
const role = (id: string) => ROLES.find(item => item.id === id) as Role

function setup(options: { role?: string; units?: Unit[]; rates?: Rates | null; crm?: CrmSettings; server?: (docs: Record<string, unknown>) => void } = {}) {
  const docs: Record<string, unknown> = {
    inventory: UNITS.fromRemote({ added: options.units ?? [unit('51')] }),
    deals: RECORD_STORES.deals.empty,
    rates: { rates: options.rates === undefined ? RATES : options.rates },
  }
  const snapshot = { ...docs } as unknown as Documents
  options.server?.(docs)
  const notify = vi.fn()
  const value = buildInventoryValue({
    documents: snapshot,
    updateDocument: vi.fn((id: string, mutation: (doc: unknown) => unknown) => { docs[id] = mutation(docs[id]) }) as never,
    store: { leads: [{ id: 'L1', name: 'Asha', exec: 'Ravi' }] },
    role: role(options.role ?? 'admin'),
    user: { email: 'boss@sterlitee.com', name: 'Boss' },
    notify,
    ...(options.crm ? { crm: options.crm } : {}),
  })
  const status = (id: string) => (UNITS.merge(docs.inventory as RecordsDoc) as unknown as Unit[]).find(item => item.id === id)?.status
  return { value, notify, status, docs }
}

beforeEach(() => {
  vi.clearAllMocks()
  activity.createActivity.mockResolvedValue({ ok: true, data: {} })
})

describe('A4 bookableUnits', () => {
  it('only bookable-flag statuses (Available, Hold) are offered', () => {
    const { value } = setup({ units: ['Available', 'Hold', 'Booked', 'Sold', 'Not released'].map((status, index) => unit(String(index + 1), { status: status as Unit['status'] })) })
    expect(value.bookableUnits.map(item => item.unitNo)).toEqual(['1', '2'])
  })

  it('clubbed units are excluded', () => {
    const { value } = setup({ units: [unit('51-52', { unitNo: '51 & 52', plot1: '51', plot2: '52', plotArea: 3000 }), unit('53')] })
    expect(value.bookableUnits.map(item => item.unitNo)).toEqual(['53'])
  })

  it('no rates -> no bookable units at all', () => {
    expect(setup({ rates: null }).value.bookableUnits).toEqual([])
  })

  it('a unit that cannot be priced (area 0) is excluded', () => {
    const { value } = setup({ units: [unit('1', { plotArea: 0 }), unit('2')] })
    expect(value.bookableUnits.map(item => item.unitNo)).toEqual(['2'])
  })

  it('price is a positive finite rate-card total', () => {
    const [first] = setup().value.bookableUnits
    expect(Number.isFinite(first.price) && first.price > 0).toBe(true)
  })

  it('a custom status flagged bookable is offered; Available un-flagged is not', () => {
    const crm = sanitizeCrmSettings({ lists: { unitStatuses: [{ id: 'Available', label: 'Available', bookable: false, available: true }, { id: 'c-open', label: 'Open', bookable: true }] } })
    const { value } = setup({ crm, units: [unit('1'), unit('2', { status: 'c-open' as Unit['status'] })] })
    expect(value.bookableUnits.map(item => item.unitNo)).toEqual(['2'])
  })

  it('empty inventory -> empty list', () => {
    expect(setup({ units: [] }).value.bookableUnits).toEqual([])
  })
})

describe('A4 setStatus locked statuses', () => {
  it.each(['Booked', 'Sold'])('refuses %s by hand from Available, with a notice', target => {
    const harness = setup()
    harness.value.setStatus('U-RP-51', target)
    expect(harness.status('U-RP-51')).toBe('Available')
    if (target === 'Sold') expect(harness.notify).toHaveBeenCalledWith('Booked and sold villas come from booking a villa for a lead')
  })

  it('setting Sold on a unit already Sold is allowed (no-op, no notice)', () => {
    const harness = setup({ units: [unit('51', { status: 'Sold' })] })
    harness.value.setStatus('U-RP-51', 'Sold')
    expect(harness.status('U-RP-51')).toBe('Sold')
    expect(harness.notify).not.toHaveBeenCalledWith('Booked and sold villas come from booking a villa for a lead')
  })

  it('Booked -> Sold by hand is refused (different locked status)', () => {
    const harness = setup({ units: [unit('51', { status: 'Booked' })] })
    harness.value.setStatus('U-RP-51', 'Sold')
    expect(harness.status('U-RP-51')).toBe('Booked')
  })

  it('an unknown status id is ignored', () => {
    const harness = setup()
    harness.value.setStatus('U-RP-51', 'Teleported')
    expect(harness.status('U-RP-51')).toBe('Available')
  })

  it('an unknown unit id with a locked status does nothing', () => {
    const harness = setup()
    harness.value.setStatus('nope', 'Sold')
    expect(harness.status('U-RP-51')).toBe('Available')
  })
})

describe('A4 release gated by releaseRoles', () => {
  const crm = (releaseRoles: string[]) => sanitizeCrmSettings({ permissions: { releaseRoles, unitStatusRoles: ['manager', 'executive'] } })

  it('admin can always release Sold -> Available', () => {
    const harness = setup({ units: [unit('51', { status: 'Sold' })], crm: crm([]) })
    harness.value.setStatus('U-RP-51', 'Available')
    expect(harness.status('U-RP-51')).toBe('Available')
  })

  it.each(['manager', 'executive'])('%s cannot release by default', id => {
    const harness = setup({ role: id, units: [unit('51', { status: 'Booked' })], crm: crm([]) })
    harness.value.setStatus('U-RP-51', 'Hold')
    expect(harness.status('U-RP-51')).toBe('Booked')
    expect(harness.notify).toHaveBeenCalledWith('Only an admin can release a booked or sold villa')
  })

  it('manager listed in releaseRoles can release; executive (not listed) still cannot', () => {
    const manager = setup({ role: 'manager', units: [unit('51', { status: 'Sold' })], crm: crm(['manager']) })
    manager.value.setStatus('U-RP-51', 'Available')
    expect(manager.status('U-RP-51')).toBe('Available')
    const exec = setup({ role: 'executive', units: [unit('51', { status: 'Sold' })], crm: crm(['manager']) })
    exec.value.setStatus('U-RP-51', 'Available')
    expect(exec.status('U-RP-51')).toBe('Sold')
    expect(exec.notify).toHaveBeenCalledWith('You do not have permission to release a booked or sold villa')
  })

  it('stale view: unit shown Available but stored Sold -> a non-releaser cannot overwrite it', () => {
    const harness = setup({ role: 'manager', crm: crm([]), server: docs => { docs.inventory = UNITS.patch(docs.inventory as RecordsDoc, 'U-RP-51', { status: 'Sold' }) } })
    harness.value.setStatus('U-RP-51', 'Hold')
    expect(harness.status('U-RP-51')).toBe('Sold')
  })

  it('a role without unit-status permission changes nothing at all', () => {
    const harness = setup({ role: 'executive', crm: sanitizeCrmSettings({ permissions: { unitStatusRoles: [] } }) })
    harness.value.setStatus('U-RP-51', 'Hold')
    expect(harness.status('U-RP-51')).toBe('Available')
  })
})

describe('A4 RecordPage convert / delete wiring', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
  const app = read('../App.tsx')
  const page = read('../pages/RecordPage.tsx')
  const recordLine = app.split('\n').find(line => line.includes('<RecordPage ')) ?? ''

  it('Convert to deal is passed only for leads when inventory.canBook', () => {
    expect(recordLine).toMatch(/convert=\{recordConfig\.module === 'leads' && inventory\.canBook \? \{[^}]*bookableUnits/)
    expect(recordLine).toMatch(/: undefined\}/)
  })

  it('RecordPage shows the Convert button only when convert is provided', () => {
    expect(page).toMatch(/\{convert && <button[^\n]*>Convert to deal<\/button>\}/)
  })

  it('Archive is passed only for leads and only for the admin role', () => {
    expect(recordLine).toMatch(/onArchive=\{recordConfig\.module === 'leads' && role\.id === 'admin' && !isArchived\(openRecord\) \?/)
  })

  it('the Archive button opens a confirm modal; it does not archive directly', () => {
    const button = page.split('\n').find(line => line.includes('>Archive lead</button>')) ?? ''
    expect(button).toMatch(/onClick=\{\(\) => \{ setMore\(false\); setDeleting\(true\) \}\}/)
    expect(button).not.toMatch(/onArchive\(/)
  })

  it('the confirm modal is a dialog with Cancel and calls onArchive only from its Archive button', () => {
    // DS-A5: the hand-built overlay became the shared Dialog (role="dialog" and the title label come from it).
    expect(page).toMatch(/\{deleting && onArchive && <Dialog title="Archive lead"/)
    expect(page).toMatch(/kept in the database/)
    expect(page.match(/submit\(onArchive\)/g)?.length).toBe(1)
  })

  it('archive patches the lead (never removes it) and logs a record_archived audit', () => {
    const onArchive = recordLine.slice(recordLine.indexOf('onArchive='))
    expect(onArchive).toMatch(/actionsFor\('leads'\)\.patch\(openRecord\.id, \{ archived: 1/)
    expect(onArchive).not.toMatch(/\.remove\(/)
    expect(onArchive).toMatch(/logAudit\('record_archived', /)
  })
})
