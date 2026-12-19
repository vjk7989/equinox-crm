import { beforeEach, describe, expect, it, vi } from 'vitest'

const activity = vi.hoisted(() => ({ createActivity: vi.fn(async (_input: unknown) => ({ ok: true as const })) }))
vi.mock('../auth/leadActivities', () => activity)
const whatsapp = vi.hoisted(() => ({ sendWhatsAppTemplate: vi.fn(async () => ({ ok: true as const })) }))
vi.mock('./whatsappTriggers', () => whatsapp)

import { DEFAULT_LISTS, type ConfigItem, type Lists } from '../../functions/src/crm/listsLib'
import { DEFAULT_STATUSES, type LeadStatus } from './leadStatuses'
import { COMPETITORS_LIST, LOSS_REASONS_LIST, asksLossReason, competitorOptions, lossNote, lossPatch, lossReasonOptions, validateLoss } from './lossReason'
import { applyStatusChange } from './statusFlow'

const item = (id: string, label: string, active = true): ConfigItem => ({ id, label, active })
const makeLists = (reasons: ConfigItem[], competitors: ConfigItem[] = []): Lists => {
  const lists = structuredClone(DEFAULT_LISTS) as Lists
  lists.custom[LOSS_REASONS_LIST] = { ...lists.custom[LOSS_REASONS_LIST], items: reasons }
  lists.custom[COMPETITORS_LIST] = { ...lists.custom[COMPETITORS_LIST], items: competitors }
  return lists
}
const REASONS = [item('r-price', 'Too costly'), item('r-loc', 'Location'), item('r-old', 'Old reason', false)]
const COMPETITORS = [item('c-acme', 'Acme Homes'), item('c-gone', 'Gone Builders', false)]
const LISTS = makeLists(REASONS, COMPETITORS)

const LOSS: LeadStatus = { id: 'lost', label: 'Lost', group: 'Sales', color: 'red', order: 3, isFinal: true, needsLossReason: true, reactivatable: true }
const LOSS_2: LeadStatus = { id: 'dead', label: 'Dead', group: 'Sales', color: 'gray', order: 4, isFinal: true, needsLossReason: true }
const OPEN: LeadStatus = { id: 'nego', label: 'Negotiation', group: 'Sales', color: 'blue', order: 1 }
const FRESH: LeadStatus = { id: 'fresh', label: 'Fresh', group: 'Sales', color: 'blue', order: 0 }
const STATUSES = [FRESH, OPEN, LOSS, LOSS_2]

const run = async (lead: Record<string, unknown>, nextId: string, loss: { reason: string; competitor: string } | null, lists: Lists = LISTS) => {
  const patchLead = vi.fn()
  const notify = vi.fn()
  await applyStatusChange({ lead, nextId, note: '', loss, lists, statuses: STATUSES, templates: [], visits: [], author: { email: 'a@x.com', name: 'A' }, patchLead, notify })
  return { patchLead, notify, patch: patchLead.mock.calls[0]?.[1] as Record<string, unknown> | undefined }
}

beforeEach(() => {
  activity.createActivity.mockClear()
  whatsapp.sendWhatsAppTemplate.mockClear()
})

describe('OA2.1 asksLossReason', () => {
  it('asks for a status flagged needsLossReason when reasons exist', () => expect(asksLossReason(LOSS, LISTS)).toBe(true))
  it('does not ask for an unflagged status', () => expect(asksLossReason(OPEN, LISTS)).toBe(false))
  it('skips the prompt when the reason list is empty', () => expect(asksLossReason(LOSS, makeLists([]))).toBe(false))
  it('skips the prompt when every reason is hidden', () => expect(asksLossReason(LOSS, makeLists([item('r-x', 'X', false)]))).toBe(false))
  it('skips the prompt when the list document is missing entirely', () => {
    const lists = structuredClone(DEFAULT_LISTS) as Lists
    delete lists.custom[LOSS_REASONS_LIST]
    expect(asksLossReason(LOSS, lists)).toBe(false)
  })
  it('undefined status never asks', () => expect(asksLossReason(undefined, LISTS)).toBe(false))
  it('a truthy non-boolean flag does not count', () => expect(asksLossReason({ ...LOSS, needsLossReason: 'yes' as never }, LISTS)).toBe(false))
  it('default statuses flag the two lost statuses', () => expect(DEFAULT_STATUSES.filter(status => status.needsLossReason).map(status => status.id).sort()).toEqual(['pre-not-interested', 'sm-lost']))
  it('default lists seed loss reasons so the prompt is on out of the box', () => expect(lossReasonOptions(DEFAULT_LISTS).length).toBeGreaterThan(0))
})

describe('OA2.1 options and validation', () => {
  it('offers only active reasons and competitors', () => {
    expect(lossReasonOptions(LISTS).map(option => option.id)).toEqual(['r-price', 'r-loc'])
    expect(competitorOptions(LISTS).map(option => option.id)).toEqual(['c-acme'])
  })
  it('accepts a listed reason with no competitor', () => expect(validateLoss({ reason: 'r-price', competitor: '' }, LISTS)).toBe(''))
  it('accepts a listed reason with a listed competitor', () => expect(validateLoss({ reason: 'r-loc', competitor: 'c-acme' }, LISTS)).toBe(''))
  it('rejects an empty reason', () => expect(validateLoss({ reason: '', competitor: '' }, LISTS)).toBe('Pick a loss reason'))
  it('rejects a reason not in the list', () => expect(validateLoss({ reason: 'r-made-up', competitor: '' }, LISTS)).toBe('Pick a loss reason'))
  it('rejects a reason the admin hid', () => expect(validateLoss({ reason: 'r-old', competitor: '' }, LISTS)).toBe('Pick a loss reason'))
  it('rejects a hidden competitor', () => expect(validateLoss({ reason: 'r-price', competitor: 'c-gone' }, LISTS)).toBe('Pick a competitor from the list'))
  it('rejects an unknown competitor', () => expect(validateLoss({ reason: 'r-price', competitor: 'c-nope' }, LISTS)).toBe('Pick a competitor from the list'))
})

describe('OA2.1 lossPatch', () => {
  it('writes all four fields on a loss', () => expect(lossPatch({ reason: 'r-price', competitor: 'c-acme' }, false, 'T', 'nego')).toEqual({ lossReason: 'r-price', lossCompetitor: 'c-acme', lostAt: 'T', lossFrom: 'nego' }))
  it('clears all four when leaving a loss status', () => expect(lossPatch(null, true, 'T', 'lost')).toEqual({ lossReason: '', lossCompetitor: '', lostAt: '', lossFrom: '' }))
  it('touches nothing on a plain move', () => expect(lossPatch(null, false, 'T', 'fresh')).toEqual({}))
  it('fromStatus defaults to empty', () => expect(lossPatch({ reason: 'r', competitor: '' }, false, 'T').lossFrom).toBe(''))
})

describe('OA2.1 lossNote', () => {
  it('names reason and competitor by label and keeps the note', () => expect(lossNote('  went cold ', { reason: 'r-price', competitor: 'c-acme' }, LISTS)).toBe('Lost: Too costly, competitor: Acme Homes. went cold'))
  it('omits competitor when none', () => expect(lossNote('', { reason: 'r-loc', competitor: '' }, LISTS)).toBe('Lost: Location'))
  it('a reason hidden later still shows its label, not the raw id', () => {
    // r-old is inactive: the history line should still read "Old reason".
    expect(lossNote('', { reason: 'r-old', competitor: '' }, LISTS)).toBe('Lost: Old reason')
  })
  it('a deleted competitor falls back to its id', () => expect(lossNote('', { reason: 'r-loc', competitor: 'c-deleted' }, LISTS)).toBe('Lost: Location, competitor: c-deleted'))
})

describe('OA2.1 applyStatusChange with a loss', () => {
  it('saves reason, competitor, lostAt and lossFrom on the lead with a history entry', async () => {
    const { patch } = await run({ id: 'L1', status: 'nego' }, 'lost', { reason: 'r-price', competitor: 'c-acme' })
    expect(patch).toMatchObject({ status: 'lost', lossReason: 'r-price', lossCompetitor: 'c-acme', lossFrom: 'nego' })
    expect(Number.isFinite(new Date(String(patch?.lostAt)).getTime())).toBe(true)
    expect(activity.createActivity).toHaveBeenCalledWith(expect.objectContaining({ leadId: 'L1', kind: 'status', body: 'Lost: Too costly, competitor: Acme Homes', meta: { from: 'nego', to: 'lost', lossReason: 'r-price', lossCompetitor: 'c-acme' } }))
  })

  it('leaving a loss status clears the four fields', async () => {
    const { patch } = await run({ id: 'L1', status: 'lost', lossReason: 'r-price', lossCompetitor: 'c-acme', lostAt: '2026-12-01T00:00:00Z', lossFrom: 'nego' }, 'nego', null)
    expect(patch).toEqual({ status: 'nego', lossReason: '', lossCompetitor: '', lostAt: '', lossFrom: '' })
  })

  it('a plain move on a never-lost lead writes only status', async () => {
    const { patch } = await run({ id: 'L1', status: 'fresh' }, 'nego', null)
    expect(patch).toEqual({ status: 'nego' })
  })

  it('same status is a no-op', async () => {
    const { patchLead } = await run({ id: 'L1', status: 'lost' }, 'lost', { reason: 'r-price', competitor: '' })
    expect(patchLead).not.toHaveBeenCalled()
  })

  it('loss -> loss keeps lossFrom as the original pre-loss stage', async () => {
    const { patch } = await run({ id: 'L1', status: 'lost', lossReason: 'r-price', lossCompetitor: '', lostAt: '2026-12-01T00:00:00Z', lossFrom: 'nego' }, 'dead', { reason: 'r-loc', competitor: '' })
    expect(patch?.lossFrom).toBe('nego')
  })

  it('loss -> loss with an empty reason list keeps the lead counted as lost (fields not wiped)', async () => {
    const { patch } = await run({ id: 'L1', status: 'lost', lossReason: 'r-price', lossCompetitor: '', lostAt: '2026-12-01T00:00:00Z', lossFrom: 'nego' }, 'dead', null, makeLists([]))
    expect(patch?.lossReason).not.toBe('')
  })

  it('entering a loss status with the prompt skipped writes no loss fields', async () => {
    const { patch } = await run({ id: 'L1', status: 'nego' }, 'lost', null, makeLists([]))
    expect(patch).toEqual({ status: 'lost' })
  })
})
