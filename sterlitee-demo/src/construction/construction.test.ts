import { describe, expect, it, vi } from 'vitest'
import { follow } from '../legal/legalTypes'
import { clearConstructionDrafts, expireDrafts, readDraft, unsentKeys, writeDraft } from './drafts'
import { withDates } from './Schedule'
import { options } from './siteUi'

vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))

describe('site drafts', () => {
  it('keeps each person their own entries, and drops old ones', async () => {
    const now = Date.parse('2026-12-22T00:00:00Z')
    await writeDraft('a@x|report|p|2026-12-22', { savedAt: now })
    await writeDraft('a@x|snag|p|new', { savedAt: now - 8 * 86_400_000 })
    await writeDraft('a@x|cache|p', {})
    await writeDraft('b@x|snag|p|new', { savedAt: now })
    expect(await expireDrafts('a@x', 7, now)).toBe(1)
    expect(await unsentKeys('a@x')).toEqual(['a@x|report|p|2026-12-22'])
    await clearConstructionDrafts('a@x')
    expect(await readDraft('a@x|report|p|2026-12-22')).toBeUndefined()
    expect(await unsentKeys('b@x')).toHaveLength(1)
  })
  it('fills in the dates that progress needs', () => {
    const row = { id: 'a', name: 'a', plannedStart: '2026-12-01', plannedEnd: '2026-12-05', actualStart: '', actualEnd: '', progress: 0, dependsOn: [], contractorId: '', cancelled: false }
    expect(withDates(row, { progress: 40 }, '2026-12-22')).toMatchObject({ actualStart: '2026-12-22', actualEnd: '' })
    expect(withDates(row, { progress: 100 }, '2026-12-22')).toMatchObject({ actualStart: '2026-12-22', actualEnd: '2026-12-22' })
    expect(withDates({ ...row, actualStart: '2026-12-01', actualEnd: '2026-12-04', progress: 100 }, { actualEnd: '' }, '2026-12-22').progress).toBe(99)
  })
  it('keeps typed text over a newer stored copy, and takes the rest', () => {
    expect(follow({ work: 'typed', issues: '' }, { work: '', issues: '' }, { work: 'theirs', issues: 'rain' })).toEqual({ work: 'typed', issues: 'rain' })
  })
  it('still shows a choice that was removed, and tells equal names apart', () => {
    expect(options([{ id: 'a1', label: 'Rao', active: true }, { id: 'b2', label: 'Rao' }], 'gone').map(item => item.label)).toEqual(['Rao (record a1)', 'Rao (record b2)', 'Removed from the list'])
    expect(options([{ id: 'r', label: 'Rain', active: false }], 'r')[0].label).toBe('Rain (removed)')
    expect(options([{ id: 'r', label: 'Rain', active: false }], '')).toEqual([])
  })
})
