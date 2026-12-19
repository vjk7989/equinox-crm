import { describe, expect, it } from 'vitest'
import { DEFAULT_WHATSAPP } from '../../../functions/src/waSettings'
import { keywordList, problems } from './WhatsAppSection'

describe('WhatsApp settings section', () => {
  it('accepts the defaults', () => {
    expect(problems(DEFAULT_WHATSAPP)).toEqual([])
  })

  it('flags out-of-range limits', () => {
    const draft = { ...DEFAULT_WHATSAPP, limits: { dailyRecipientCap: -1, perLeadMarketingPerWeek: 15, minGapSeconds: 2 } }
    expect(problems(draft)).toHaveLength(3)
  })

  it('flags a blank number and missing opt-out keywords', () => {
    const draft = { ...DEFAULT_WHATSAPP, optOutKeywords: [], limits: { ...DEFAULT_WHATSAPP.limits, dailyRecipientCap: NaN } }
    expect(problems(draft)).toHaveLength(2)
  })

  it('parses keywords upper-cased and de-duplicated', () => {
    expect(keywordList('stop, Unsubscribe,\nstop, ')).toEqual(['STOP', 'UNSUBSCRIBE'])
  })
})
