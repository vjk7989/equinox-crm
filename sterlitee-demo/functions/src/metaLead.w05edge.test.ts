import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Data = Record<string, unknown>
type Ref = { path: string }

// W0.5 edge cases (Meta attribution at intake). In-memory Firestore harness copied from metaLead.meta.test.ts.
const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  const writes: Array<{ op: 'set' | 'create'; path: string; data: Data }> = []
  let autoId = 0
  const snapshot = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const db = {
    doc: (path: string): Ref & { get: () => Promise<ReturnType<typeof snapshot>> } => ({ path, get: async () => snapshot(path) }),
    collection: (name: string) => {
      const query = (filters: [string, unknown][]): { where: (field: string, op: string, value: unknown) => unknown; get: () => Promise<unknown> } => ({
        where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
        get: async () => {
          const found = [...docs.entries()].filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, value]) => data[field] === value))
          return { docs: found.map(([path, data]) => ({ id: path.slice(name.length + 1), data: () => structuredClone(data) })) }
        },
      })
      return { doc: (id?: string) => ({ path: `${name}/${id ?? `auto-${++autoId}`}` }), ...query([]) }
    },
    runTransaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const pending: Array<() => void> = []
      const tx = {
        get: async (ref: Ref & { get?: () => Promise<unknown> }) => (ref.get && !ref.path ? ref.get() : snapshot(ref.path)),
        set: (ref: Ref, data: Data, options?: { merge?: boolean }) => {
          pending.push(() => {
            docs.set(ref.path, options?.merge ? { ...(docs.get(ref.path) ?? {}), ...data } : data)
            writes.push({ op: 'set', path: ref.path, data })
          })
        },
        create: (ref: Ref, data: Data) => {
          pending.push(() => {
            if (docs.has(ref.path)) throw new Error('ALREADY_EXISTS')
            docs.set(ref.path, data)
            writes.push({ op: 'create', path: ref.path, data })
          })
        },
      }
      const result = await work(tx)
      pending.forEach(apply => apply())
      return result
    },
  }
  return { docs, writes, db, reset: () => { docs.clear(); writes.length = 0; autoId = 0 } }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))

import { sanitizeMeta } from './metaLib'
import { fetchMetaLead, processLeadgen, type FetchLike } from './metaProcess'

const TOKEN = 'page-token-w05'
const NOW = new Date('2026-12-16T10:00:00.000Z')

const graphLead = (extra: Data = {}) => ({
  created_time: '2026-12-16T09:59:00+0000', form_id: 'F-1', ad_id: 'AD-1', ad_name: 'Spring ad',
  campaign_id: 'C-1', campaign_name: 'Spring', adset_id: 'AS-1', adset_name: 'Pune 25-45', platform: 'fb',
  field_data: [{ name: 'full_name', values: ['Asha Rao'] }, { name: 'phone_number', values: ['p:+919876543210'] }],
  ...extra,
})
const graph = (payload: Data): FetchLike => async () => ({ ok: true, status: 200, json: async () => payload })
const settingsOf = (meta: Data = {}) => ({ meta: sanitizeMeta(meta), googleAdsAssignees: ['Ravi', 'Meera'] })
const change = (leadgenId = 'LG-1') => ({ leadgenId, formId: 'F-1', pageId: 'P-1', adId: 'AD-1' })
const crmLeads = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_leads/')).map(([, data]) => data)
const ingest = (payload: Data, leadgenId = 'LG-1', meta: Data = {}) => processLeadgen(fake.db as never, settingsOf(meta), change(leadgenId), TOKEN, graph(payload))
const attributionOf = () => crmLeads()[0].attribution as Data

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fake.docs.set('shared_documents/access', { doc: { users: ['Ravi', 'Meera', 'Kavya'].map(name => ({ name, email: `${name.toLowerCase()}@sterlitee.com`, status: name === 'Meera' ? 'Invited' : 'Active' })) } })
  fake.docs.set('integrations/meta', { verifyToken: 'v' })
  fake.docs.set('integrations/googleAds', { key: 'k', assignees: ['Ravi', 'Meera'], nextIndex: 0 })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('AC1: Graph FIELDS', () => {
  it('requests campaign_id, adset_id and adset_name alongside the existing fields', async () => {
    const fetchImpl = vi.fn(async (_url: string, _init: { signal: AbortSignal }) => ({ ok: true, status: 200, json: async () => ({}) }))
    await fetchMetaLead('LG-1', TOKEN, fetchImpl)
    const fields = new URL(fetchImpl.mock.calls[0][0]).searchParams.get('fields')?.split(',') ?? []
    expect(fields).toEqual(expect.arrayContaining(['campaign_id', 'adset_id', 'adset_name', 'campaign_name', 'ad_id', 'ad_name', 'form_id', 'platform', 'field_data']))
    expect(new Set(fields).size).toBe(fields.length)
  })
})

describe('AC2: attribution on a new lead', () => {
  it('stores every attribution key from a full Graph lead', async () => {
    expect(await ingest(graphLead())).toBe('created')
    expect(attributionOf()).toEqual({
      channel: 'meta', campaignId: 'C-1', campaignName: 'Spring', adsetId: 'AS-1', adsetName: 'Pune 25-45', adId: 'AD-1', adName: 'Spring ad', formId: 'F-1', platform: 'fb',
    })
  })

  it('omits missing keys entirely (no undefined values) and keeps channel', async () => {
    await ingest({ field_data: graphLead().field_data })
    const attribution = attributionOf()
    // adId/formId fall back to the webhook change.
    expect(attribution).toEqual({ channel: 'meta', adId: 'AD-1', formId: 'F-1' })
    expect(Object.values(attribution)).not.toContain(undefined)
  })

  it('omits empty-string values', async () => {
    await ingest(graphLead({ campaign_id: '', campaign_name: '', adset_id: '', adset_name: '', ad_name: '', platform: '' }))
    expect(attributionOf()).toEqual({ channel: 'meta', adId: 'AD-1', formId: 'F-1' })
  })

  it('omits null values', async () => {
    await ingest(graphLead({ campaign_id: null, campaign_name: null, adset_id: null, adset_name: null, ad_name: null, platform: null }))
    expect(attributionOf()).toEqual({ channel: 'meta', adId: 'AD-1', formId: 'F-1' })
  })

  it('omits whitespace-only values (they are empty)', async () => {
    await ingest(graphLead({ campaign_id: '  ', campaign_name: ' \t ', adset_id: ' ', adset_name: '\n', ad_name: '   ', platform: ' ' }))
    expect(attributionOf()).toEqual({ channel: 'meta', adId: 'AD-1', formId: 'F-1' })
  })

  it('numeric ids are never stored as undefined or as non-strings', async () => {
    await ingest(graphLead({ campaign_id: 120210000000001, adset_id: 120210000000002 }))
    const attribution = attributionOf()
    expect(Object.values(attribution).every(value => typeof value === 'string' && value !== '')).toBe(true)
    expect(attribution.campaignId === undefined || attribution.campaignId === '120210000000001').toBe(true)
  })

  it.each([['ig'], ['fb'], ['IG']])('platform %s is stored as given', async platform => {
    await ingest(graphLead({ platform }))
    expect(attributionOf().platform).toBe(platform)
  })

  it('a missing Graph ad_id falls back to the webhook adId; a missing form_id to the webhook formId', async () => {
    await ingest(graphLead({ ad_id: undefined, form_id: undefined }))
    expect(attributionOf()).toMatchObject({ adId: 'AD-1', formId: 'F-1' })
  })

  it('a missing ad_id with no webhook adId omits adId', async () => {
    await processLeadgen(fake.db as never, settingsOf(), { leadgenId: 'LG-1', formId: 'F-1', pageId: 'P-1' }, TOKEN, graph(graphLead({ ad_id: undefined })))
    expect(attributionOf()).not.toHaveProperty('adId')
  })

  it('a very long campaign name is stored intact', async () => {
    const long = 'C'.repeat(5000)
    await ingest(graphLead({ campaign_name: long }))
    expect(attributionOf().campaignName).toBe(long)
  })

  it('Graph keys outside the attribution set are not copied (e.g. channel override)', async () => {
    await ingest(graphLead({ channel: 'google', adgroup_id: 'X' }))
    expect(attributionOf().channel).toBe('meta')
    expect(attributionOf()).not.toHaveProperty('adgroup_id')
  })
})

describe('AC3: duplicate path writes no attribution', () => {
  it('an existing lead with the same phone is left byte-for-byte unchanged', async () => {
    const old = { id: 'L-OLD', name: 'Old', phone: '9876543210', phoneKey: '9876543210', exec: 'Kavya' }
    fake.docs.set('crm_leads/L-OLD', structuredClone(old))
    expect(await ingest(graphLead())).toBe('duplicate')
    expect(fake.docs.get('crm_leads/L-OLD')).toEqual(old)
    expect(crmLeads()).toHaveLength(1)
    expect(fake.writes.some(write => 'attribution' in write.data)).toBe(false)
    expect(fake.docs.get('meta_leads/LG-1')).toMatchObject({ status: 'duplicate', leadId: 'L-OLD' })
  })

  it('an existing lead that already has attribution keeps its original attribution', async () => {
    const prior = { channel: 'meta', campaignName: 'Old campaign' }
    fake.docs.set('crm_leads/L-OLD', { id: 'L-OLD', phone: '9876543210', phoneKey: '9876543210', attribution: prior })
    await ingest(graphLead({ campaign_name: 'New campaign' }))
    expect(fake.docs.get('crm_leads/L-OLD')?.attribution).toEqual(prior)
  })

  it('a re-delivery of a created leadgen does not rewrite attribution', async () => {
    await ingest(graphLead())
    const before = structuredClone(attributionOf())
    const writesBefore = fake.writes.length
    expect(await ingest(graphLead({ campaign_name: 'Changed' }))).toBe('skipped')
    expect(attributionOf()).toEqual(before)
    expect(fake.writes.length).toBe(writesBefore)
  })
})

describe('AC4: assignment still uses chooseAssignee', () => {
  it('round-robins across configured assignees and each lead still gets attribution', async () => {
    await ingest(graphLead(), 'LG-1', { assignees: ['Ravi', 'Kavya'] })
    await ingest(graphLead({ field_data: [{ name: 'full_name', values: ['B'] }, { name: 'phone_number', values: ['9000000002'] }] }), 'LG-2', { assignees: ['Ravi', 'Kavya'] })
    const leads = crmLeads()
    expect(leads.map(lead => lead.exec).sort()).toEqual(['Kavya', 'Ravi'])
    expect(leads.every(lead => (lead.attribution as Data)?.channel === 'meta')).toBe(true)
    expect(fake.docs.get('integrations/meta')?.nextIndex).toBe(2)
  })

  it('an empty assignee list leaves the lead unassigned but still attributed', async () => {
    await ingest(graphLead(), 'LG-1', { assignees: [] })
    expect(crmLeads()[0]).toMatchObject({ exec: '', attribution: { channel: 'meta' } })
  })
})
