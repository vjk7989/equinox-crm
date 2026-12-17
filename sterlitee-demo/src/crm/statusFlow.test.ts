import { beforeEach, describe, expect, it, vi } from 'vitest'

const activity = vi.hoisted(() => ({ createActivity: vi.fn(async () => ({ ok: true as const })) }))
vi.mock('../auth/leadActivities', () => activity)
const whatsapp = vi.hoisted(() => ({ sendWhatsAppTemplate: vi.fn(async () => ({ ok: true as const })) }))
vi.mock('./whatsappTriggers', () => whatsapp)

import { applyStageChange, type StageChangeInput } from './statusFlow'

const DEAL = { id: 'D1', stage: 'Negotiation', customer: 'Asha', unit: 'Villa 51', value: 1e7, exec: 'Ravi', project: 'Sterlitee Regal Park' }
const TEMPLATE = { id: 'tpl-1', name: 'Blocking', channel: 'whatsapp' as const, body: 'Hi', updatedBy: '', updatedAt: 0 }
const run = (nextStage: string, extra: Partial<StageChangeInput> = {}) => {
  const patchDeal = vi.fn()
  const notify = vi.fn()
  const done = applyStageChange({ deal: DEAL, nextStage, note: '', rules: {}, templates: [TEMPLATE], author: { email: 'ravi@sterlitee.com', name: 'Ravi' }, patchDeal, notify, ...extra })
  return { patchDeal, notify, done }
}

beforeEach(() => {
  activity.createActivity.mockClear()
  whatsapp.sendWhatsAppTemplate.mockClear()
})

describe('applyStageChange with custom stage ids (T15)', () => {
  it('moves a deal to an admin-added stage and logs it', async () => {
    const { patchDeal, done } = run('c-blocking')
    await done
    expect(patchDeal).toHaveBeenCalledWith('D1', { stage: 'c-blocking' })
    expect(activity.createActivity).toHaveBeenCalledWith(expect.objectContaining({ leadId: 'D1', kind: 'status', meta: { from: 'Negotiation', to: 'c-blocking' } }))
  })

  it('a custom stage with an auto-send rule sends its template', async () => {
    const { done } = run('c-blocking', { rules: { 'c-blocking': { autoTemplateId: 'tpl-1' } } })
    await done
    expect(whatsapp.sendWhatsAppTemplate).toHaveBeenCalledWith(expect.objectContaining({ event: 'deal_stage', recordId: 'D1' }))
  })

  it('built-in stages still work', async () => {
    const { patchDeal, done } = run('Token Paid')
    await done
    expect(patchDeal).toHaveBeenCalledWith('D1', { stage: 'Token Paid' })
  })

  it.each(['Booked', 'c-ab', 'C-BLOCK', ''])('refuses the unknown stage %p without writing anything', async stage => {
    const { patchDeal, done } = run(stage)
    await done
    expect(patchDeal).not.toHaveBeenCalled()
    expect(activity.createActivity).not.toHaveBeenCalled()
  })

  it('moving to the current stage is a no-op', async () => {
    const { patchDeal, done } = run('Negotiation')
    await done
    expect(patchDeal).not.toHaveBeenCalled()
  })
})
