import { describe, expect, it } from 'vitest'
import { emailKey, newUnsubscribeKey, signUnsubscribe } from './mailLib'
import { handleUnsubscribe } from './mailUnsubscribe'
import { makeDb } from './waFakeDb.testutil'

type Data = Record<string, unknown>
const NOW = 1_000_000
const KEY = newUnsubscribeKey()
const EMAIL = 'ravi@example.com'

const setup = (withKey = true) => {
  const docs = new Map<string, Data>()
  if (withKey) docs.set('integrations/mail', { unsubscribeKey: KEY })
  docs.set('crm_leads/L1', { name: 'Ravi', email: EMAIL })
  return { docs, db: makeDb(docs).db }
}
const token = (email = EMAIL, leadId = 'L1', key = KEY) => signUnsubscribe(key, { email, leadId })

describe('handleUnsubscribe', () => {
  it('GET shows a confirmation with a POST form and changes nothing', async () => {
    const { docs, db } = setup()
    const out = await handleUnsubscribe(db, 'GET', token(), NOW)
    expect(out.status).toBe(200)
    expect(out.html).toContain('method="post"')
    expect(out.html).not.toContain(EMAIL)
    expect([...docs.keys()].filter(path => path.startsWith('mail_optouts/') || path.startsWith('lead_activities/'))).toEqual([])
    expect(docs.get('crm_leads/L1')).not.toHaveProperty('emailOptOut')
  })
  it('POST records the opt-out, the lead flag and one activity, and never echoes the address', async () => {
    const { docs, db } = setup()
    const out = await handleUnsubscribe(db, 'POST', token(), NOW)
    expect(out.status).toBe(200)
    expect(out.html).not.toContain(EMAIL)
    expect(docs.get(`mail_optouts/${emailKey(EMAIL)}`)).toEqual({ at: NOW, leadId: 'L1' })
    expect(docs.get('crm_leads/L1')).toMatchObject({ emailOptOut: true, email: EMAIL })
    const activity = docs.get(`lead_activities/mail-optout-${emailKey(EMAIL)}`) as Data
    expect(activity).toMatchObject({ lead_id: 'L1', kind: 'email', body: 'Unsubscribed from emails' })
    expect(JSON.stringify(activity)).not.toContain(EMAIL)
  })
  it('is idempotent: a second POST adds no activity and keeps the first timestamp of the activity', async () => {
    const { docs, db } = setup()
    await handleUnsubscribe(db, 'POST', token(), NOW)
    expect((await handleUnsubscribe(db, 'POST', token(), NOW + 5000)).status).toBe(200)
    expect([...docs.keys()].filter(path => path.startsWith('lead_activities/'))).toHaveLength(1)
    expect((docs.get(`lead_activities/mail-optout-${emailKey(EMAIL)}`) as Data).at).toBe(new Date(NOW).toISOString())
  })
  it('still records the opt-out when the lead has been deleted', async () => {
    const { docs, db } = setup()
    docs.delete('crm_leads/L1')
    expect((await handleUnsubscribe(db, 'POST', token(), NOW)).status).toBe(200)
    expect(docs.has(`mail_optouts/${emailKey(EMAIL)}`)).toBe(true)
    expect(docs.has('crm_leads/L1')).toBe(false)
  })
  it.each([
    ['tampered', () => `${token().split('.')[0]}.AAAA`],
    ['signed with another key', () => token(EMAIL, 'L1', newUnsubscribeKey())],
    ['empty', () => ''],
    ['garbage', () => 'not a token'],
    ['swapped payload', () => `${Buffer.from(JSON.stringify({ e: 'other@x.co', l: 'L1' })).toString('base64url')}.${token().split('.')[1]}`],
  ])('returns 400 and writes nothing for a %s token', async (_name, make) => {
    for (const method of ['GET', 'POST']) {
      const { docs, db } = setup()
      const before = structuredClone([...docs.entries()])
      const out = await handleUnsubscribe(db, method, make(), NOW)
      expect(out.status).toBe(400)
      expect(out.html).not.toContain(EMAIL)
      expect([...docs.entries()]).toEqual(before)
    }
  })
  it('returns 400 for a missing or non-string token and does not create the key', async () => {
    const { docs, db } = setup(false)
    expect((await handleUnsubscribe(db, 'POST', token(), NOW)).status).toBe(400)
    expect((await handleUnsubscribe(db, 'GET', undefined, NOW)).status).toBe(400)
    expect(docs.has('integrations/mail')).toBe(false)
  })
  it.each(['PUT', 'DELETE', 'PATCH', 'HEAD', 'OPTIONS'])('returns 405 for %s', async method => {
    const { docs, db } = setup()
    expect((await handleUnsubscribe(db, method, token(), NOW)).status).toBe(405)
    expect(docs.has(`mail_optouts/${emailKey(EMAIL)}`)).toBe(false)
  })
})
