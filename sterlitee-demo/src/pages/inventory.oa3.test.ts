import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { Unit } from '../data'
import type { Rates } from '../crm/pricing'
import { sanitizeLists } from '../../functions/src/crm/listsLib'
import { Inventory } from './Inventory'
import { timeLeft } from './inventory/VillaControls'
import { layoutTiles, trackFill } from './siteMapSvg'

vi.mock('../firebase', () => ({ storage: {}, db: {}, auth: { currentUser: { email: 'me@x.com' } }, functions: {} }))
vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn() }))

const RATES = { baseRate: 10000, constructionRate: 4000, clubhouse: 300000, infraRate: 400, bescomRate: 150, gstConstruction: 0.05, gstAdditional: 0.18, legal: 50000, maintenanceRate: 4, maintenanceMonths: 24, corpusRate: 40, gstMaintenance: 0.18, fallbackFactor: 2, far: [{ dimension: '30 X 50', facing: 'East', bua: 3000 }], sizes: [{ dimension: '30 X 50', plotArea: 1500 }], plc: [] } as Rates
const unit = (no: string, extra: Record<string, unknown> = {}) => ({ id: `V-${no}`, project: 'Proj X', tower: '', floor: 0, unitNo: no, config: 'Villa', carpet: 0, sba: 0, facing: 'East', price: 0, rate: 0, status: 'Available', rera: '', plotArea: 1500, buaOverride: 0, ...extra }) as unknown as Unit
const html = (units: Unit[]) => renderToStaticMarkup(createElement(Inventory, { units, rates: RATES, onOpen: () => undefined }))

describe('timeLeft', () => {
  it('formats days, hours, minutes and ended', () => {
    expect(timeLeft(1000 + 26 * 3600000, 1000)).toBe('1d 2h')
    expect(timeLeft(1000 + 3 * 3600000 + 20 * 60000, 1000)).toBe('3h 20m')
    expect(timeLeft(1000 + 12 * 60000, 1000)).toBe('12m')
    expect(timeLeft(1000, 1000)).toBe('')
  })
})

describe('site map colours', () => {
  const items = sanitizeLists({}).agreementStatuses
  it('uses the track list colour and a fallback for unset values', () => {
    expect(trackFill('Signed', items)).toBe('#2e9f5b')
    expect(trackFill(undefined, items)).toBe('#9aa3af')
  })
  it('fillFor overrides the status colour per villa', () => {
    const tiles = layoutTiles([{ id: 'a', unitNo: '1', status: 'Available' }, { id: 'b', unitNo: '2', status: 'Available' }], [], 8, unit => (unit.id === 'a' ? '#111111' : undefined))
    expect(tiles.map(tile => tile.fill)).toEqual(['#111111', '#2e9f5b'])
  })
})

describe('Inventory villa cards', () => {
  const future = Date.now() + 5 * 3600000
  it('shows block holder, countdown, restriction with reason, owner and tags', () => {
    const out = html([
      unit('1', { status: 'Hold', block: { by: 'a@x.com', byName: 'Asha', at: 0, until: future, extensions: 0 } }),
      unit('2', { restriction: { typeId: 'Lien', reason: 'Bank charge', by: 'x', at: 0 }, ownerParty: 'Landowner', ownerSharePct: 40 }),
    ])
    expect(out).toContain('Blocked by Asha')
    expect(out).toMatch(/[45]h \d+m left/)
    expect(out).toContain('Restricted')
    expect(out).toContain('Bank charge')
    expect(out).toContain('Owner: Landowner')
    expect(out).toContain('(40%)')
  })
  it('offers Block on a free villa and Extend/Release only on a block of mine', () => {
    const free = html([unit('1')])
    expect(free).toContain('>Block<')
    expect(free).not.toContain('>Extend<')
    const mine = html([unit('1', { status: 'Hold', block: { by: 'ME@x.com', byName: 'Me', at: 0, until: future, extensions: 0 } })])
    expect(mine).toContain('>Extend<')
    expect(mine).toContain('>Release<')
    const theirs = html([unit('1', { status: 'Hold', block: { by: 'a@x.com', byName: 'A', at: 0, until: future, extensions: 0 } })])
    expect(theirs).not.toContain('>Extend<')
    expect(theirs).not.toContain('>Block<')
  })
  it('takes the heading from the villas and no longer hard-codes the project', () => {
    expect(html([unit('1')])).toContain('Proj X')
    expect(html([unit('1')])).not.toContain('Sterlitee Regal Park')
  })
  it('has the Reports tab and no assign tab without the write hook', () => {
    const out = html([unit('1')])
    expect(out).toContain('>Reports<')
    expect(out).not.toContain('>Villa types<')
  })
})
