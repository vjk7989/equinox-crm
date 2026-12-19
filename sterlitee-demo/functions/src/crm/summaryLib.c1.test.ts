import { describe, expect, it } from 'vitest'
import { computeKpis as appKpis } from '../../../src/crm/dashboardKpis'
import { DEFAULT_DASHBOARD } from '../../../src/crm/dashboardSettings'
import { sanitizeLists } from './listsLib'
import { computeKpis } from './summaryLib'

const NOW = new Date('2026-12-18T10:00:00.000Z')
const LISTS = sanitizeLists(undefined)
type Rows = Array<Record<string, unknown>>
const leads = [{ id: 'L1' }, { id: 'L2' }, { id: 'L3' }]
const siteVisit = (visits: Rows, rows: Rows = leads, deals: Rows = [], lists = LISTS) =>
  computeKpis({ leads: rows, deals, visits, inventory: [] }, lists, DEFAULT_DASHBOARD, NOW).stageCounts.find(stage => stage.id === 'Site Visit')?.count

describe('Site Visit funnel row: done visits', () => {
  it('no visits and no deals gives 0; an empty store gives 0', () => {
    expect(siteVisit([])).toBe(0)
    expect(computeKpis({}, LISTS, DEFAULT_DASHBOARD, NOW).stageCounts.find(stage => stage.id === 'Site Visit')?.count).toBe(0)
  })

  it('several done visits for one lead count once', () => {
    expect(siteVisit([{ id: 'V1', leadId: 'L1', status: 'Completed' }, { id: 'V2', leadId: 'L1', status: 'Completed' }, { id: 'V3', leadId: 'L1', status: 'Completed' }])).toBe(1)
  })

  it('Scheduled, Rescheduled, No-show and Cancelled visits are ignored', () => {
    expect(siteVisit(['Scheduled', 'Rescheduled', 'No-show', 'Cancelled'].map((status, index) => ({ id: `V${index}`, leadId: 'L1', status })))).toBe(0)
  })

  it('a lead with one done and one No-show visit counts once', () => {
    expect(siteVisit([{ leadId: 'L2', status: 'No-show' }, { leadId: 'L2', status: 'Completed' }])).toBe(1)
  })

  it('status missing does not count', () => {
    expect(siteVisit([{ id: 'V1', leadId: 'L1' }, { id: 'V2', leadId: 'L2', status: '' }, { id: 'V3', leadId: 'L3', status: null }])).toBe(0)
  })

  it('status in another case ("completed", "COMPLETED") does not count (ids are case-sensitive)', () => {
    expect(siteVisit([{ leadId: 'L1', status: 'completed' }, { leadId: 'L2', status: 'COMPLETED' }])).toBe(0)
  })

  it('a renamed done status still counts, because the visit stores the status id', () => {
    const lists = sanitizeLists({ visitStatuses: [{ id: 'Completed', label: 'Visited', state: 'done' }] })
    expect(siteVisit([{ leadId: 'L1', status: 'Completed' }], leads, [], lists)).toBe(1)
  })

  it('a visit storing the renamed label instead of the id does not count', () => {
    const lists = sanitizeLists({ visitStatuses: [{ id: 'Completed', label: 'Visited', state: 'done' }] })
    expect(siteVisit([{ leadId: 'L1', status: 'Visited' }], leads, [], lists)).toBe(0)
  })

  it('a custom status the admin marks done counts; Completed switched to open stops counting', () => {
    const lists = sanitizeLists({ visitStatuses: [{ id: 'Completed', label: 'Completed', state: 'open' }, { id: 'c-walkedthru', label: 'Walked through', state: 'done' }] })
    expect(siteVisit([{ leadId: 'L1', status: 'Completed' }, { leadId: 'L2', status: 'c-walkedthru' }], leads, [], lists)).toBe(1)
  })
})

describe('Site Visit funnel row: visits without a lead and archived leads', () => {
  it('done visits with no leadId count once each by their own id', () => {
    expect(siteVisit([{ id: 'V1', status: 'Completed' }, { id: 'V2', status: 'Completed' }, { id: 'V2', status: 'Completed' }])).toBe(2)
  })

  it('done visits with leadId "" count by id like those with no leadId', () => {
    expect(siteVisit([{ id: 'V1', leadId: '', status: 'Completed' }, { id: 'V2', leadId: '', status: 'Completed' }])).toBe(2)
  })

  it('two lead-less visits with no id but different times count as two', () => {
    expect(siteVisit([{ when: '2026-12-01T10:00', status: 'Completed' }, { when: '2026-12-02T10:00', status: 'Completed' }])).toBe(2)
  })

  it('two lead-less visits with no id and no time each count once', () => {
    expect(siteVisit([{ status: 'Completed' }, { status: 'Completed' }])).toBe(2)
  })

  it('a visit whose lead is archived (not in the store) is excluded', () => {
    expect(siteVisit([{ leadId: 'GONE', status: 'Completed' }])).toBe(0)
  })

  it('a visit whose lead is archived is excluded even when no leads are loaded at all', () => {
    expect(siteVisit([{ leadId: 'GONE', status: 'Completed' }], [])).toBe(0)
  })

  it('a lead-less visit whose id equals a lead id does not merge with that lead', () => {
    expect(siteVisit([{ id: 'L1', status: 'Completed' }, { leadId: 'L1', status: 'Completed' }])).toBe(2)
  })
})

describe('Site Visit funnel row: deals at the stage', () => {
  it('deals at Site Visit with no visits are counted', () => {
    expect(siteVisit([], leads, [{ id: 'D1', stage: 'Site Visit' }, { id: 'D2', stage: 'Site Visit' }])).toBe(2)
  })

  it('a lead with both a done visit and a deal at Site Visit is counted once', () => {
    expect(siteVisit([{ leadId: 'L1', status: 'Completed' }], leads, [{ id: 'D1', stage: 'Site Visit', leadId: 'L1' }])).toBe(1)
  })

  it('a deal at Site Visit with no leadId counts once by its own deal id', () => {
    expect(siteVisit([{ leadId: 'L1', status: 'Completed' }], leads, [{ id: 'D1', stage: 'Site Visit' }, { id: 'D1', stage: 'Site Visit' }])).toBe(2)
  })

  it('done visits only affect the Site Visit row, not other stages', () => {
    const counts = computeKpis({ leads, deals: [], visits: [{ leadId: 'L1', status: 'Completed' }], inventory: [] }, LISTS, DEFAULT_DASHBOARD, NOW).stageCounts
    expect(counts.filter(stage => stage.id !== 'Site Visit').every(stage => stage.count === 0)).toBe(true)
  })

  it('a hidden Site Visit stage with no deals drops the row even when visits exist', () => {
    const lists = sanitizeLists({ dealStages: [{ id: 'Site Visit', label: 'Site Visit', active: false }] })
    expect(siteVisit([{ leadId: 'L1', status: 'Completed' }], leads, [], lists)).toBeUndefined()
  })

  it('the app entry point gives the same funnel', () => {
    const store = { leads, deals: [{ id: 'D1', stage: 'Site Visit' }], visits: [{ leadId: 'L1', status: 'Completed' }, { id: 'V9', status: 'Completed' }, { leadId: 'GONE', status: 'Completed' }], inventory: [] }
    expect(computeKpis(store, LISTS, DEFAULT_DASHBOARD, NOW).stageCounts).toEqual(appKpis(store, LISTS, DEFAULT_DASHBOARD, NOW).stageCounts)
  })
})
