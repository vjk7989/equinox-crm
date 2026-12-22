import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import { hitHref } from '../search/searchHits'
import { FIGURE_TILES } from './tileFigures'
import { parseUserViews } from './userViews'

vi.mock('../firebase', () => ({ auth: {}, db: {} }))

describe('saved views, own tiles and search', () => {
  it('drops broken saved views and keeps the rest', () => {
    const good = { id: 'v1', name: 'Hot', page: 'leads', filters: { q: 'a', custom: { x: 'y', bad: 1 } } }
    expect(parseUserViews({ views: [good, { id: 'v2' }, null], tiles: ['open-tasks', 3] })).toEqual({
      views: [{ id: 'v1', name: 'Hot', page: 'leads', filters: { q: 'a', status: '', view: '', custom: { x: 'y' } } }], tiles: ['open-tasks'],
    })
    expect(parseUserViews(undefined)).toEqual({ views: [], tiles: [] })
  })
  it('counts a tile from the same records its list shows, never overdue without a date', () => {
    const store = { leads: [], visits: [], tasks: [{ id: 'T1', status: 'Open', title: 'Old', start: '2026-01-01T00:00:00.000Z' }, { id: 'T2', status: 'Open', title: 'Undated', start: '' }] }
    const context = { lists: DEFAULT_LISTS, taskOverdueDays: 0, staleLeadDays: 7, isLive: () => true, now: Date.parse('2026-12-22T00:00:00.000Z') }
    const tile = (id: string) => FIGURE_TILES.find(item => item.id === id)!.items(store, context)
    expect(tile('open-tasks').map(item => item.date)).toEqual(['2026-01-01', ''])
    expect(tile('overdue-tasks').map(item => item.id)).toEqual(['T1'])
  })
  it('links a search result to its page', () => {
    expect(hitHref({ kind: 'lead', id: 'L 1', title: '', subtitle: '' })).toBe('#/leads/L%201')
    expect(hitHref({ kind: 'unit', id: 'U1', title: '', subtitle: '' })).toBe('#/inventory')
  })
})
