import { describe, expect, it } from 'vitest'
import { confirmSentence, keptGroups, kindOf, recordGroups } from './eraseText'
import { ERASABLE } from '../../functions/src/privacy/privacyLib'

describe('erase lists', () => {
  it('says why each kind is kept and never shows an id that holds a phone number', () => {
    expect(keptGroups(['crm_bookings/B1', 'crm_bookings/B2', 'partner_keys/phone-9876543210', 'wa_bot_sessions/9876543210'], {
      'crm_bookings/B1': 'A booking is a finance record and is kept.', 'crm_bookings/B2': 'A booking is a finance record and is kept.',
      'partner_keys/phone-9876543210': 'Protects a partner’s commission claim.', 'wa_bot_sessions/9876543210': 'Shares the number or email with someone who is not being erased.',
    })).toEqual([
      { label: 'Bookings', why: 'A booking is a finance record and is kept.', count: 2, ids: ['B1', 'B2'] },
      { label: 'Partner claims', why: 'Protects a partner’s commission claim.', count: 1, ids: [] },
      { label: 'WhatsApp bot chats', why: 'Shares the number or email with someone who is not being erased.', count: 1, ids: [] },
    ])
    expect(JSON.stringify(recordGroups([{ collection: 'wa_bot_sessions', id: '9876543210', fields: ['all'], name: '' }]))).not.toContain('9876543210')
  })
})

describe('plain words for every kind', () => {
  const kinds = [...Object.keys(ERASABLE), 'crm_receipts', 'crm_demands', 'crm_bookings', 'partner_keys', 'wa_bot_sessions', 'crm_not_listed_yet']
  const record = (collection: string, name = '', fields: string[] = []) => ({ collection, id: 'x', fields, name })

  it('never shows a stored collection name', () => {
    const words = [...kinds.map(kindOf), confirmSentence({ records: kinds.map(kind => record(kind)), looked: 'phone ending 3210', kept: [] }, name => name), ...keptGroups(kinds.map(kind => `${kind}/x`)).map(group => group.label)]
    expect(words.join(' | ')).not.toMatch(/crm_|[a-z]_[a-z]/)
    expect(kindOf('crm_receipts')).toBe('Receipts')
    expect(kindOf('crm_not_listed_yet')).toBe('Not listed yet')
  })

  it('says who, how much and that it is final before erasing', () => {
    const records = [record('crm_leads', 'Meena Raman', ['name', 'phone']), record('crm_calls', 'Meena Raman', ['customerNumber']), record('partner_keys')]
    expect(confirmSentence({ records, looked: 'phone ending 3210', kept: [] }, name => name)).toBe('Meena Raman, phone ending 3210: 1 lead, 1 call and 1 partner claim will be erased. This cannot be undone.')
    // A lead that only loses some fields keeps its own, different, name out of the sentence.
    const merged = [{ id: 'a', name: '', on: '' }, { id: 'b', name: '', on: '' }]
    expect(confirmSentence({ records: [record('crm_leads', 'Ravi Kumar', ['phone'])], looked: 'phone ending 3210', kept: ['crm_bookings/b'], mergedBefore: merged }, name => name))
      .toBe('phone ending 3210: 1 lead will be erased. So will the history of 2 leads merged in earlier. 1 record is kept. This cannot be undone.')
  })
})
