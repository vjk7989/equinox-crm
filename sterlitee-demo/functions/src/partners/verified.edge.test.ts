import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as kit from './portalKit.testutil'
import { all, db, docs, row } from './portalKit.testutil'

vi.mock('firebase-admin/auth', async () => (await import('./portalKit.testutil')).authMock)
vi.mock('firebase-admin/firestore', async () => (await import('./portalKit.testutil')).firestoreMock)
const { onLeadWritten, recordLeadPartner } = await import('./verified')
const { partnerIdOf, samePartner, verifiedPartner } = await import('./verifiedLib')
const { syncBookingCommission } = await import('../finance/commissions')

type Lead = Record<string, unknown>
const RECORD = 'lead_partners/L1'
const LIST = [{ id: 'c-aaa111', label: 'c-aaa111 Realty', active: true }, { id: 'c-bbb222', label: 'c-bbb222 Realty', active: true }]
const configure = (firstPartnerApproval: boolean) => kit.settings({ commission: { rules: [{ id: 'r', kind: 'percent', rateBp: 100 }] }, partners: { firstPartnerApproval } })
const event = (before: Lead | undefined, after: Lead | undefined) => () => recordLeadPartner(db, 'L1', before && { name: 'Kiran', ...before }, after && { name: 'Kiran', ...after })
const kinds = () => all('notifications').map(item => item.kind)
// Who the booking's commission goes to when the lead says `partner`.
const paidTo = async (partner: unknown) => {
  docs.set('crm_leads/L1', { name: 'Kiran', partner })
  await syncBookingCommission(db, 'B1')
  return docs.get('crm_commissions/C-B1')?.partnerId
}

beforeEach(() => {
  kit.start()
  configure(false)
  docs.set('crm_bookings/B1', { status: 'confirmed', dealId: 'D1', agreedValuePaise: 100_000_000, projectId: 'regal' })
  docs.set('crm_deals/D1', { leadId: 'L1' })
})

describe('who earns the commission', () => {
  it('without a record: the partner on the lead, as before', async () => {
    expect(await paidTo('c-bbb222')).toBe('c-bbb222')
  })
  it.each(['c-bbb222', 'c-bbb222 Realty', 'Unknown Broker', '', undefined, 42])('with a record: never the browser value %j', async written => {
    docs.set(RECORD, { partner: 'c-aaa111', how: 'created' })
    expect(await paidTo(written)).toBe('c-aaa111')
  })
  it.each(['c-aaa111', '', undefined])('nobody while the first partner waits for approval (lead says %j)', async written => {
    docs.set(RECORD, { partner: '', how: 'first-set-pending' })
    expect(await paidTo(written)).toBeUndefined()
  })
  it('nobody for a lead without a partner', async () => {
    expect(await paidTo('   ')).toBeUndefined()
  })
})

describe('what a change records', () => {
  it('created with a partner: accepted, with approval on as well', async () => {
    for (const approval of [false, true]) {
      docs.delete(RECORD)
      configure(approval)
      await event(undefined, { partner: ' c-aaa111 ' })()
      expect(row(RECORD)).toMatchObject({ partner: 'c-aaa111', how: 'created' })
    }
    expect(kinds()).toEqual([])
  })
  it('first partner added later: counts with approval off, waits with it on', async () => {
    await event({}, { partner: 'c-aaa111', updatedBy: 'exe@x.com' })()
    expect(row(RECORD)).toMatchObject({ partner: 'c-aaa111', how: 'first-set', by: 'exe@x.com' })
    docs.delete(RECORD)
    configure(true)
    await event({}, { partner: 'c-aaa111', updatedBy: 'exe@x.com' })()
    expect(row(RECORD)).toMatchObject({ partner: '', how: 'first-set-pending', flagged: 'c-aaa111', flaggedBy: 'exe@x.com' })
    expect(await paidTo('c-aaa111')).toBeUndefined()
  })
  it('cleared: keeps the partner and flags it', async () => {
    await event(undefined, { partner: 'c-aaa111' })()
    await event({ partner: 'c-aaa111' }, { partner: '' })()
    expect(row(RECORD)).toMatchObject({ partner: 'c-aaa111', flagged: '' })
    expect(new Set(kinds())).toEqual(new Set(['partner_mismatch']))
  })
  it('nothing for a deleted lead, an unrelated edit or a partner that is not text', async () => {
    await event({ partner: 'c-aaa111' }, undefined)()
    await event({ partner: 'c-aaa111', status: 'x' }, { partner: ' c-aaa111 ', status: 'y' })()
    await event(undefined, { partner: { id: 'c-aaa111' } })()
    expect(docs.has(RECORD)).toBe(false)
  })
})

describe('events late, repeated or out of order', () => {
  it('a repeated event changes nothing and tells nobody twice', async () => {
    const create = event(undefined, { partner: 'c-aaa111' })
    const change = event({ partner: 'c-aaa111' }, { partner: 'c-bbb222' })
    await create()
    await change()
    const notified = kinds().length
    await change()
    await create()
    expect(row(RECORD).partner).toBe('c-aaa111')
    expect(kinds()).toHaveLength(notified)
  })
  it('a repeated first partner waiting for approval is not also reported as changed', async () => {
    configure(true)
    const add = event({}, { partner: 'c-aaa111' })
    await add()
    await add()
    expect(row(RECORD)).toMatchObject({ partner: '', how: 'first-set-pending' })
    expect(new Set(kinds())).toEqual(new Set(['partner_pending']))
  })
  it('a change that arrives before the creation keeps the partner of the creation', async () => {
    await event({ partner: 'c-aaa111' }, { partner: 'c-bbb222' })()
    await event(undefined, { partner: 'c-aaa111' })()
    expect(row(RECORD).partner).toBe('c-aaa111')
    expect(await paidTo('c-bbb222')).toBe('c-aaa111')
  })
  it.each(['c-bbb222', ''])('with approval on, a second change to %j that arrives first does not approve the partner', async second => {
    configure(true)
    await event({ partner: 'c-aaa111' }, { partner: second })()
    await event({}, { partner: 'c-aaa111' })()
    expect(await paidTo('c-aaa111')).toBeUndefined()
  })
  it('the admins are still told when the first attempt fails after recording', async () => {
    const add = event({}, { partner: 'c-aaa111' })
    kit.before.push({ on: 'create notifications/', run: () => { throw Object.assign(new Error('unavailable'), { code: 14 }) } })
    await expect(add()).rejects.toThrow()
    await add()
    expect(kinds()).toContain('partner_added')
  })
  it('two events at once leave one record, the first to commit', async () => {
    kit.hooks.beforeCommit = () => void docs.set(RECORD, { partner: 'c-bbb222', how: 'created' })
    await event(undefined, { partner: 'c-aaa111' })()
    expect(row(RECORD).partner).toBe('c-bbb222')
  })
})

describe('the phone keys the trigger writes back', () => {
  // Delivers each write to the trigger as Firestore would, until a run changes nothing.
  const settle = async (before: Lead | undefined) => {
    for (let runs = 1; runs <= 10; runs += 1) {
      const after = structuredClone(row('crm_leads/L1'))
      await onLeadWritten(db, 'L1', before, after)
      if (JSON.stringify(row('crm_leads/L1')) === JSON.stringify(after)) return runs
      before = after
    }
    return Infinity
  }
  it.each([['+91 98765 00001', undefined], ['', ''], ['abc', null], [undefined, '12'], [9876500001, '0 98765-00002']])('settle after one write for %j and %j', async (phone, altPhone) => {
    docs.set('crm_leads/L1', { name: 'K', partner: 'c-aaa111', phone, altPhone })
    expect(await settle(undefined)).toBeLessThanOrEqual(2)
    expect(kinds()).toEqual([])
  })
  it('end at the current number when an older event arrives last', async () => {
    docs.set('crm_leads/L1', { name: 'K', phone: '9876500002' })
    await settle(undefined)
    const current = structuredClone(row('crm_leads/L1'))
    await onLeadWritten(db, 'L1', undefined, { name: 'K', phone: '9876500001' })
    await settle(current)
    expect(row('crm_leads/L1').phoneKey).toBe('9876500002')
  })
  it('do not bring back a lead deleted meanwhile', async () => {
    await onLeadWritten(db, 'L1', undefined, { name: 'K', phone: '9876500001' })
    expect(docs.has('crm_leads/L1')).toBe(false)
  })
})

describe('free-text names', () => {
  it.each(['c-aaa111', 'C-AAA111', ' c-aaa111  REALTY ', 'C-aaa111\tRealty', 'c-aaa111\u00a0Realty'])('%j is the listed partner', name => {
    expect(partnerIdOf(name, LIST)).toBe('c-aaa111')
    expect(samePartner(name, 'c-aaa111', LIST)).toBe(true)
  })
  it.each(['c-aaa111 Realty Ltd', 'cp', 'cpa', 'c-aaa111Realty', ''])('%j is not', name => {
    expect(samePartner(name, 'c-aaa111', LIST)).toBe(false)
  })
  it('a name on no list stays as written and is compared with itself only', async () => {
    expect(verifiedPartner({ partner: ' Unknown Broker ' }, undefined, LIST)).toBe('Unknown Broker')
    await event(undefined, { partner: 'Unknown Broker' })()
    await event({ partner: 'Unknown Broker' }, { partner: 'unknown   broker' })()
    expect(kinds()).toEqual([])
    await event({ partner: 'unknown   broker' }, { partner: 'c-bbb222' })()
    expect(row(RECORD)).toMatchObject({ partner: 'Unknown Broker', flagged: 'c-bbb222' })
  })
  it('a change between a partner\'s id and its name is no change', async () => {
    await event(undefined, { partner: 'c-aaa111' })()
    await event({ partner: 'c-aaa111' }, { partner: 'C-AAA111  realty' })()
    expect(row(RECORD)).not.toHaveProperty('flagged')
    expect(kinds()).toEqual([])
  })
})
