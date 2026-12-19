import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Edge cases for WhatsApp opt-in read from custom_disclaimer_responses: mapFieldData (4th param) and ingestMetaLead.
// In-memory Firestore harness adapted from metaLead.w05edge.test.ts, with tx.update added for the duplicate path.
type Data = Record<string, unknown>
type Ref = { path: string }

const fake = vi.hoisted(() => {
  const docs = new Map<string, Data>()
  let autoId = 0
  const snapshot = (path: string) => ({ exists: docs.has(path), data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined) })
  const db = {
    doc: (path: string) => ({ path, get: async () => snapshot(path) }),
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
        set: (ref: Ref, data: Data, options?: { merge?: boolean }) => { pending.push(() => docs.set(ref.path, options?.merge ? { ...(docs.get(ref.path) ?? {}), ...data } : data)) },
        create: (ref: Ref, data: Data) => {
          pending.push(() => {
            if (docs.has(ref.path)) throw new Error('ALREADY_EXISTS')
            docs.set(ref.path, data)
          })
        },
        update: (ref: Ref, data: Data) => {
          pending.push(() => {
            if (!docs.has(ref.path)) throw new Error('NOT_FOUND')
            docs.set(ref.path, { ...docs.get(ref.path), ...data })
          })
        },
      }
      const result = await work(tx)
      pending.forEach(apply => apply())
      return result
    },
  }
  return { docs, db, reset: () => { docs.clear(); autoId = 0 } }
})

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => fake.db, FieldValue: { serverTimestamp: () => 'SERVER_TIME' } }))

import { mapFieldData, sanitizeMeta, type MetaLead } from './metaLib'
import { ingestMetaLead } from './metaProcess'

const MAP = { wa_opt_in: 'waOptIn' } as const
const field = (name: string, ...values: string[]) => ({ name, values })
const optIn = (responses: unknown, fieldMap: Record<string, string> = MAP, fieldData: MetaLead['field_data'] = []) =>
  mapFieldData(fieldData, fieldMap as never, 10, responses as never).waOptIn

describe('mapFieldData opt-in from custom_disclaimer_responses (AC 3)', () => {
  it('is_checked true, "true", "1" (any case, padded) with a mapped key set waOptIn', () => {
    for (const checked of [true, 'true', 'TRUE', ' True ', '1', ' 1 ']) expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: checked }])).toBe(true)
  })

  it('checkbox_key in a different case or padded still matches the lowercase fieldMap key', () => {
    for (const key of ['WA_OPT_IN', 'Wa_Opt_In', '  wa_opt_in  ']) expect(optIn([{ checkbox_key: key, is_checked: true }])).toBe(true)
  })

  it('a fieldMap key stored mixed-case is lowercased by sanitizeMeta, so it still matches', () => {
    const { fieldMap } = sanitizeMeta({ fieldMap: { 'WA_Opt_In ': 'waOptIn' } })
    expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: true }], fieldMap)).toBe(true)
  })

  it('is_checked "false", 0, "0", "yes", "on", null, undefined, false, {} do not count', () => {
    for (const checked of ['false', 0, '0', 'yes', 'on', 'checked', null, undefined, false, {}, [], '']) {
      expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: checked }])).toBe(false)
    }
  })

  // Behaviour per the AC's literal list: the number 1 is not one of true / 'true' / '1'.
  it('is_checked as the number 1 does not count', () => {
    expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: 1 }])).toBe(false)
  })

  it('responses that are not an array, or contain null/primitive entries, never throw', () => {
    for (const responses of [undefined, null, 'wa_opt_in', 42, { checkbox_key: 'wa_opt_in', is_checked: true }]) expect(optIn(responses)).toBe(false)
    expect(optIn([null, undefined, 7, 'x', [], { checkbox_key: 'wa_opt_in', is_checked: true }])).toBe(true)
  })

  it('checkbox_key missing, empty, numeric or an object is ignored', () => {
    for (const key of [undefined, '', '   ', 5, { k: 'wa_opt_in' }]) expect(optIn([{ checkbox_key: key, is_checked: true }], { ...MAP, '5': 'waOptIn' })).toBe(key === 5)
  })

  it('two responses for the same key, one checked and one unchecked, end as opted in in either order', () => {
    expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: true }, { checkbox_key: 'wa_opt_in', is_checked: false }])).toBe(true)
    expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: false }, { checkbox_key: 'wa_opt_in', is_checked: true }])).toBe(true)
  })

  it('a checked key mapped to anything other than waOptIn does not opt in, and does not fill that field either', () => {
    for (const target of ['note', 'phone', 'name', 'email', 'city']) {
      const result = mapFieldData([], { consent: target } as never, 10, [{ checkbox_key: 'consent', is_checked: true }])
      expect(result.waOptIn).toBe(false)
      expect(result.notes).toEqual([])
    }
  })

  it('an empty fieldMap never opts in, even for the default opt-in key', () => {
    expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: true }], {})).toBe(false)
  })

  it('a key that only exists on Object.prototype is not treated as mapped', () => {
    expect(optIn([{ checkbox_key: 'constructor', is_checked: true }, { checkbox_key: '__proto__', is_checked: true }], {})).toBe(false)
  })

  it('an unchecked box never overrides a field_data yes', () => {
    expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: false }], MAP, [field('wa_opt_in', 'Yes')])).toBe(true)
    expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: 'false' }], MAP, [field('wa_opt_in', 'I agree to be contacted')])).toBe(true)
  })

  // Behaviour: opt-in is an OR of both sources; a field_data "no" does not veto a checked disclaimer box.
  it('field_data "no" plus a checked disclaimer box opts in', () => {
    expect(optIn([{ checkbox_key: 'wa_opt_in', is_checked: true }], MAP, [field('wa_opt_in', 'no')])).toBe(true)
  })

  it('disclaimer responses do not disturb the other mapped fields', () => {
    const result = mapFieldData([field('full_name', 'Asha'), field('phone_number', '+919876543210')], MAP, 10, [{ checkbox_key: 'wa_opt_in', is_checked: true }])
    expect(result).toMatchObject({ name: 'Asha', phone: '9876543210', waOptIn: true, notes: [], flags: [] })
  })
})

// ---- ingestMetaLead: stamps on create and on duplicate ----

const NOW = new Date('2026-12-19T10:00:00.000Z')
const settingsOf = (fieldMap: Data = MAP) => ({ meta: sanitizeMeta({ fieldMap }), googleAdsAssignees: ['Ravi'] })
const lead = (extra: Partial<MetaLead> = {}, id = 'LG-1'): MetaLead => ({
  id, form_id: 'F-1', platform: 'fb',
  field_data: [field('full_name', 'Asha Rao'), field('phone_number', '+919876543210')],
  ...extra,
})
const leads = () => [...fake.docs.entries()].filter(([path]) => path.startsWith('crm_leads/')).map(([, data]) => data)
const ingest = (extra: Partial<MetaLead>, id?: string, fieldMap?: Data) => ingestMetaLead(fake.db as never, settingsOf(fieldMap), lead(extra, id))

beforeEach(() => {
  fake.reset()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  fake.docs.set('shared_documents/access', { doc: { users: [{ name: 'Ravi', email: 'ravi@sterlitee.com', status: 'Active' }] } })
  fake.docs.set('integrations/meta', { verifyToken: 'v' })
  fake.docs.set('integrations/googleAds', { key: 'k', assignees: ['Ravi'], nextIndex: 0 })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('ingestMetaLead opt-in stamps', () => {
  it('a checked disclaimer sets waOptIn, waOptInAt and waOptInSource meta_form on a new lead', async () => {
    expect(await ingest({ custom_disclaimer_responses: [{ checkbox_key: 'WA_OPT_IN', is_checked: '1' }] })).toBe('created')
    expect(leads()[0]).toMatchObject({ waOptIn: true, waOptInAt: NOW.toISOString(), waOptInSource: 'meta_form' })
  })

  it('an unchecked or unmapped disclaimer writes no opt-in fields at all', async () => {
    await ingest({ custom_disclaimer_responses: [{ checkbox_key: 'wa_opt_in', is_checked: false }] }, 'LG-1')
    expect(leads()[0]).not.toHaveProperty('waOptIn')
    expect(leads()[0]).not.toHaveProperty('waOptInAt')
    fake.docs.clear()
    fake.docs.set('shared_documents/access', { doc: { users: [] } })
    await ingest({ custom_disclaimer_responses: [{ checkbox_key: 'wa_opt_in', is_checked: true }] }, 'LG-2', {})
    expect(leads()[0]).not.toHaveProperty('waOptIn')
  })

  it('a duplicate enquiry with a checked box stamps an existing lead that had not opted in', async () => {
    await ingest({}, 'LG-1')
    const [path] = [...fake.docs.keys()].filter(key => key.startsWith('crm_leads/'))
    expect(await ingest({ custom_disclaimer_responses: [{ checkbox_key: 'wa_opt_in', is_checked: true }] }, 'LG-2')).toBe('duplicate')
    expect(fake.docs.get(path)).toMatchObject({ waOptIn: true, waOptInAt: NOW.toISOString(), waOptInSource: 'meta_form' })
  })

  it('never clears or restamps an existing opt-in: a later unchecked box or a later checked box leaves it as it was', async () => {
    await ingest({}, 'LG-1')
    const [path] = [...fake.docs.keys()].filter(key => key.startsWith('crm_leads/'))
    const earlier = { waOptIn: true, waOptInAt: '2026-01-01T00:00:00.000Z', waOptInSource: 'website' }
    fake.docs.set(path, { ...fake.docs.get(path), ...earlier })
    await ingest({ custom_disclaimer_responses: [{ checkbox_key: 'wa_opt_in', is_checked: false }], field_data: [field('phone_number', '+919876543210'), field('wa_opt_in', 'no')] }, 'LG-2')
    expect(fake.docs.get(path)).toMatchObject(earlier)
    await ingest({ custom_disclaimer_responses: [{ checkbox_key: 'wa_opt_in', is_checked: true }] }, 'LG-3')
    expect(fake.docs.get(path)).toMatchObject(earlier)
  })

  it('field_data "no" with a checked disclaimer opts the new lead in', async () => {
    await ingest({ field_data: [field('phone_number', '+919876543210'), field('wa_opt_in', 'no')], custom_disclaimer_responses: [{ checkbox_key: 'wa_opt_in', is_checked: true }] })
    expect(leads()[0]).toMatchObject({ waOptIn: true, waOptInSource: 'meta_form' })
  })

  it('custom_disclaimer_responses of the wrong type does not break ingest', async () => {
    expect(await ingest({ custom_disclaimer_responses: 'yes' as never })).toBe('created')
    expect(leads()[0]).not.toHaveProperty('waOptIn')
  })
})
