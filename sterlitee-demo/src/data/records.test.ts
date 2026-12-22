import { describe, expect, it } from 'vitest'
import { SOURCES, TEMPERATURES, UNIT_STATUS } from './index'
import { LEADS_STORE, RECORD_STORES } from './records'

const lead = (extra: Record<string, unknown> = {}) => ({ id: 'l1', name: 'Asha', source: 'Meta', created: '2026-12-01', ...extra })
const firstAdded = (raw: Record<string, unknown>) => LEADS_STORE.fromRemote({ added: [raw] }).added[0]
const many = (count: number) => Array.from({ length: count }, (_, index) => lead({ id: `l${index}` }))

describe('lead options (B1)', () => {
  it('SOURCES lists the default sources, Meta lead-ad labels after Meta, Google Ads and Website before Channel Partner', () => {
    expect([...SOURCES]).toEqual(['Walk-in', 'IVR', 'Meta', 'Meta Lead Ad', 'Instagram Lead Ad', 'Google Ads', 'Website', 'Channel Partner'])
  })

  it('TEMPERATURES is Hot, Warm, Cold', () => {
    expect([...TEMPERATURES]).toEqual(['Hot', 'Warm', 'Cold'])
  })

  it('an unknown source falls back to the first source', () => {
    expect(firstAdded(lead({ source: 'Newspaper' })).source).toBe('Walk-in')
  })
})

describe('lead temperature (B1)', () => {
  it.each(['Hot', 'Warm', 'Cold'])('keeps %s through fromRemote', temperature => {
    expect(firstAdded(lead({ temperature })).temperature).toBe(temperature)
  })

  it('trims a padded valid temperature', () => {
    expect(firstAdded(lead({ temperature: '  Hot ' })).temperature).toBe('Hot')
  })

  it.each([['hot'], ['Boiling'], [''], [3], [null]])('drops invalid temperature %j instead of defaulting', temperature => {
    const row = firstAdded(lead({ temperature }))
    expect(row).toBeDefined()
    expect('temperature' in row).toBe(false)
  })

  it('omits temperature when absent', () => {
    expect('temperature' in firstAdded(lead())).toBe(false)
  })

  it('add() keeps Hot and drops an invalid temperature', () => {
    expect(LEADS_STORE.add(LEADS_STORE.empty, lead({ temperature: 'Hot' })).added[0].temperature).toBe('Hot')
    expect('temperature' in LEADS_STORE.add(LEADS_STORE.empty, lead({ temperature: 'Tepid' })).added[0]).toBe(false)
  })

  it('patch() ignores an invalid temperature and applies a valid one', () => {
    const doc = LEADS_STORE.add(LEADS_STORE.empty, lead({ temperature: 'Cold' }))
    expect(LEADS_STORE.patch(doc, 'l1', { temperature: 'Lukewarm' })).toBe(doc)
    expect(LEADS_STORE.patch(doc, 'l1', { temperature: 'Warm' }).added[0].temperature).toBe('Warm')
  })
})

describe('lead optional dates (B1)', () => {
  it.each(['followUpDate', 'revisitDate'])('%s accepts YYYY-MM-DD', field => {
    expect(firstAdded(lead({ [field]: '2026-12-20' }))[field]).toBe('2026-12-20')
  })

  it.each(['followUpDate', 'revisitDate'])('%s drops garbage, empty and non-string values without defaulting', field => {
    for (const value of ['not a date', '', '   ', 20261220, null]) {
      const row = firstAdded(lead({ [field]: value }))
      expect(field in row, `${field}=${JSON.stringify(value)}`).toBe(false)
    }
  })

  it('a garbage required created date still falls back (required fields are defaulted)', () => {
    expect(firstAdded(lead({ created: 'garbage' })).created).toBe(new Date(0).toISOString())
  })

  it('keeps the other optional text fields and omits them when absent', () => {
    const row = firstAdded(lead({ altPhone: '9876543210', calledBy: 'Ravi', visitHandledBy: 'Meera', cpName: 'Acme', cpPhone: '9123456780' }))
    expect(row).toMatchObject({ altPhone: '9876543210', calledBy: 'Ravi', visitHandledBy: 'Meera', cpName: 'Acme', cpPhone: '9123456780' })
    const bare = firstAdded(lead())
    for (const field of ['altPhone', 'calledBy', 'visitHandledBy', 'cpName', 'cpPhone', 'partner']) expect(field in bare, field).toBe(false)
  })
})

describe('MAX_ADDED 10000 (B1)', () => {
  it('fromRemote keeps exactly 10000 of 10000', () => {
    expect(LEADS_STORE.fromRemote({ added: many(10000) }).added).toHaveLength(10000)
  })

  it('fromRemote caps 10001 at the first 10000', () => {
    const added = LEADS_STORE.fromRemote({ added: many(10001) }).added
    expect(added).toHaveLength(10000)
    expect(added[9999].id).toBe('l9999')
  })

  it('add() accepts the 10000th record and refuses the 10001st', () => {
    const full = LEADS_STORE.fromRemote({ added: many(9999) })
    const atLimit = LEADS_STORE.add(full, lead({ id: 'new-1' }))
    expect(atLimit.added).toHaveLength(10000)
    expect(LEADS_STORE.add(atLimit, lead({ id: 'new-2' }))).toBe(atLimit)
  })
})

describe('fromRemote input edges (B1)', () => {
  it.each([[null], [undefined], ['x'], [[]], [{}]])('returns an empty doc for %j', raw => {
    expect(LEADS_STORE.fromRemote(raw)).toEqual({ added: [], updated: {}, removed: [] })
  })

  it('drops rows without id or name and duplicate ids', () => {
    const added = LEADS_STORE.fromRemote({ added: [lead({ id: '' }), lead({ name: '' }), lead(), lead({ name: 'Dup' })] }).added
    expect(added.map(row => [row.id, row.name])).toEqual([['l1', 'Asha']])
  })
})

describe('Google Ads webhook leads load in the client', () => {
  // Shape written by functions/src/googleAdsLead.ts: source 'Google Ads', budget 0 and no config field.
  const webhookLead = { id: 'L-GA-0123456789', name: 'Asha Rao', phone: '9876543210', email: 'asha@example.com', source: 'Google Ads', budget: 0, project: 'Sterlitee Regal Park', status: 'pre-fresh', exec: 'Ravi', city: 'Pune', created: '2026-12-17' }

  it('keeps source Google Ads and the other fields', () => {
    expect(firstAdded(webhookLead)).toMatchObject({ source: 'Google Ads', budget: 0, status: 'pre-fresh', exec: 'Ravi', created: '2026-12-17' })
  })

  // Round-2 decision: an unknown config stays blank, it is not turned into an invented one.
  it('leaves config blank when the webhook sends none', () => {
    expect(firstAdded(webhookLead).config ?? '').toBe('')
  })
})

describe('Unit schema (INV-2)', () => {
  const UNITS = RECORD_STORES.inventory
  const base = { id: 'U-RP-51', project: 'Sterlitee Regal Park', tower: '', floor: 0, unitNo: '51', config: 'Villa', carpet: 0, sba: 0, facing: 'East', price: 0, rate: 0, status: 'Available', rera: '' }
  const load = (raw: Record<string, unknown>) => UNITS.fromRemote({ added: [raw] }).added[0]

  it('UNIT_STATUS is Available, Hold, Booked, Sold, Not released', () => {
    expect([...UNIT_STATUS]).toEqual(['Available', 'Hold', 'Booked', 'Sold', 'Not released'])
  })

  it.each(['Available', 'Hold', 'Booked', 'Sold', 'Not released'])('keeps status %s', status => {
    expect(load({ ...base, status }).status).toBe(status)
  })

  it.each(['Blocked', 'available', ''])('falls back to Available for retired or unknown status %j', status => {
    expect(load({ ...base, status }).status).toBe('Available')
  })

  it('loads an old unit without plotArea/buaOverride as 0 and omits the optional fields', () => {
    const row = load(base)
    expect(row).toMatchObject({ plotArea: 0, buaOverride: 0 })
    for (const key of ['dimension', 'plc', 'plot1', 'plot2', 'note', 'leadId', 'dealId', 'soldBy']) expect(key in row, key).toBe(false)
  })

  it('keeps the new pricing and booking fields', () => {
    const row = load({ ...base, plotArea: 1492, buaOverride: 3282.4, dimension: '61.5 x 55', plc: 'Corner Site', plot1: '51', plot2: '52', note: 'Corner', leadId: 'L1', dealId: 'D-1' })
    expect(row).toMatchObject({ plotArea: 1492, buaOverride: 3282.4, dimension: '61.5 x 55', plc: 'Corner Site', plot1: '51', plot2: '52', note: 'Corner', leadId: 'L1', dealId: 'D-1' })
  })

  it.each([[-5, 0], ['1500', 1500], ['abc', 0], [Number.NaN, 0]])('clamps, parses or drops a plotArea %j to %j', (plotArea, expected) => {
    expect(load({ ...base, plotArea }).plotArea).toBe(expected)
  })

  it('requires a unit number', () => {
    expect(UNITS.fromRemote({ added: [{ ...base, unitNo: '' }] }).added).toEqual([])
  })

  it('the inventory store has an empty seed', () => {
    expect(UNITS.merge(UNITS.empty)).toEqual([])
  })
})

describe('tasks store (T12.5)', () => {
  const TASKS = RECORD_STORES.tasks
  const task = (extra: Record<string, unknown> = {}) => ({ id: 'T-1', title: 'Call: Asha', kind: 'call', leadId: 'L1', lead: 'Asha', exec: 'Ravi', start: '2026-12-18T05:30:00.000Z', end: '2026-12-18T06:00:00.000Z', status: 'Open', notes: 'Bring brochure', calSync: '', ...extra })
  const load = (raw: Record<string, unknown>) => TASKS.fromRemote({ added: [raw] }).added[0]

  it('is registered in RECORD_STORES and DOCUMENT_IDS with an empty seed', async () => {
    const { DOCUMENT_IDS } = await import('../config')
    expect(RECORD_STORES).toHaveProperty('tasks')
    expect(DOCUMENT_IDS).toContain('tasks')
    expect(TASKS.merge(TASKS.empty)).toEqual([])
  })

  it('keeps a full task row', () => {
    expect(load(task())).toEqual(task())
  })

  it('requires a title', () => {
    expect(TASKS.fromRemote({ added: [task({ title: '' }), task({ id: 'T-2', title: '   ' })] }).added).toEqual([])
  })

  it.each(['call', 'meeting', 'task'])('keeps kind %s', kind => {
    expect(load(task({ kind })).kind).toBe(kind)
  })

  it.each(['site_visit', 'Call', ''])('falls back to call for an unknown kind %j', kind => {
    expect(load(task({ kind })).kind).toBe('call')
  })

  it.each(['Open', 'Done', 'Cancelled'])('keeps status %s', status => {
    expect(load(task({ status })).status).toBe(status)
  })

  it.each(['Scheduled', 'done', ''])('falls back to Open for an unknown status %j', status => {
    expect(load(task({ status })).status).toBe('Open')
  })

  // Cutting on read would write the cut text back on the next edit.
  it('keeps long notes whole', () => {
    expect(load(task({ notes: 'x'.repeat(130) })).notes).toHaveLength(130)
  })

  it('omits optional fields when absent and drops a bad end date', () => {
    const row = load({ id: 'T-1', title: 'Task', kind: 'task', exec: 'Ravi', start: '2026-12-18T05:30:00.000Z', status: 'Open', end: 'later' })
    for (const key of ['leadId', 'lead', 'end', 'notes', 'calSync']) expect(key in row, key).toBe(false)
  })

  it('caps added tasks at 10000', () => {
    const added = TASKS.fromRemote({ added: Array.from({ length: 10001 }, (_, index) => task({ id: `T-${index}` })) }).added
    expect(added).toHaveLength(10000)
  })
})

describe('visits schema for calendar sync (T12.5)', () => {
  const VISITS = RECORD_STORES.visits
  const visit = (extra: Record<string, unknown> = {}) => ({ id: 'V-1', when: '2026-12-18T05:30:00.000Z', lead: 'Asha', project: 'Sterlitee Regal Park', exec: 'Ravi', status: 'Scheduled', feedback: '', ...extra })
  const load = (raw: Record<string, unknown>) => VISITS.fromRemote({ added: [raw] }).added[0]

  it("VISIT_STATUS ends with 'Cancelled'", async () => {
    const { VISIT_STATUS } = await import('./index')
    expect([...VISIT_STATUS]).toEqual(['Scheduled', 'Completed', 'No-show', 'Rescheduled', 'Cancelled'])
    expect(load(visit({ status: 'Cancelled' })).status).toBe('Cancelled')
  })

  it('keeps leadId, end and calSync when present', () => {
    expect(load(visit({ leadId: 'L1', end: '2026-12-18T06:30:00.000Z', calSync: 'synced' }))).toMatchObject({ leadId: 'L1', end: '2026-12-18T06:30:00.000Z', calSync: 'synced' })
  })

  it('loads an old visit without the new fields, leaving them absent', () => {
    const row = load(visit())
    expect(row).toMatchObject({ id: 'V-1', status: 'Scheduled', lead: 'Asha' })
    for (const key of ['leadId', 'end', 'calSync']) expect(key in row, key).toBe(false)
  })

  it('drops an invalid end instead of defaulting it', () => {
    expect('end' in load(visit({ end: 'soon' }))).toBe(false)
  })

  it('still requires the lead name', () => {
    expect(VISITS.fromRemote({ added: [visit({ lead: '' })] }).added).toEqual([])
  })
})

describe('schedule rows survive the stores', () => {
  it('a built site visit and task load unchanged', async () => {
    const { buildScheduledRow } = await import('../crm/schedule')
    const base = { leadId: 'L1', leadName: 'Asha', project: 'Sterlitee Regal Park', start: '2026-12-18T05:30:00.000Z', minutes: 60, exec: 'Ravi', notes: 'Hi' }
    for (const kind of ['site_visit', 'call'] as const) {
      const built = buildScheduledRow({ ...base, kind }, 1)
      if ('error' in built) throw new Error(built.error)
      expect(RECORD_STORES[built.table].fromRemote({ added: [built.row] }).added[0]).toEqual(built.row)
    }
  })
})

describe('admin-added list items (T15 custom ids)', () => {
  const load = (store: keyof typeof RECORD_STORES, raw: Record<string, unknown>) => RECORD_STORES[store].fromRemote({ added: [raw] }).added[0] as Record<string, unknown> | undefined
  const deal = (extra: Record<string, unknown> = {}) => ({ id: 'D1', unit: 'Villa 51', unitId: 'U-RP-51', customer: 'Asha', phone: '', email: '', value: 1e7, exec: 'Ravi', stage: 'Token Paid', project: 'Sterlitee Regal Park', created: '2026-12-01', ...extra })
  const unit = (extra: Record<string, unknown> = {}) => ({ id: 'U1', project: 'Sterlitee Regal Park', tower: '', floor: 0, unitNo: '51', config: 'Villa', carpet: 0, sba: 0, facing: 'East', price: 0, rate: 0, status: 'Available', ...extra })
  const visit = (extra: Record<string, unknown> = {}) => ({ id: 'V1', when: '2026-12-18T05:00:00.000Z', lead: 'Asha', project: 'Sterlitee Regal Park', exec: 'Ravi', status: 'Scheduled', ...extra })
  const payment = (extra: Record<string, unknown> = {}) => ({ id: 'P1', booking: 'D1', customer: 'Asha', milestone: 'Plinth', due: '2026-12-20', amount: 100, paid: 0, status: 'Due', mode: 'UPI', ...extra })
  const task = (extra: Record<string, unknown> = {}) => ({ id: 'T-1', title: 'Call: Asha', kind: 'call', leadId: '', lead: '', exec: 'Ravi', start: '2026-12-18T05:30:00.000Z', status: 'Open', ...extra })

  it.each([
    ['lead source', 'leads', () => lead({ source: 'c-newspaper' }), 'source'],
    ['lead config', 'leads', () => lead({ config: 'c-duplex1' }), 'config'],
    ['lead project', 'leads', () => lead({ project: 'c-phase2x' }), 'project'],
    ['lead temperature', 'leads', () => lead({ temperature: 'c-boiling' }), 'temperature'],
    ['deal stage', 'deals', () => deal({ stage: 'c-blocking' }), 'stage'],
    ['unit status', 'inventory', () => unit({ status: 'c-blocked' }), 'status'],
    ['visit status', 'visits', () => visit({ status: 'c-onhold' }), 'status'],
    ['payment mode', 'payments', () => payment({ mode: 'c-cash01' }), 'mode'],
    ['payment milestone', 'payments', () => payment({ milestone: 'c-slab05' }), 'milestone'],
  ] as const)('%s accepts a custom id', (_name, store, make, field) => {
    const raw = make() as Record<string, unknown>
    expect(load(store, raw)?.[field]).toBe(raw[field])
  })

  it('old fallbacks are unchanged: unknown non-custom values still fall back', () => {
    expect(load('leads', lead({ source: 'Newspaper' }))?.source).toBe('Walk-in')
    expect(load('deals', deal({ stage: 'Booked!' }))?.stage).toBe('Enquiry')
    expect(load('inventory', unit({ status: 'Blocked' }))?.status).toBe('Available')
    expect(load('visits', visit({ status: 'Postponed' }))?.status).toBe('Scheduled')
  })

  it('malformed custom ids fall back like any unknown value', () => {
    expect(load('leads', lead({ source: 'c-ab' }))?.source).toBe('Walk-in')
    expect(load('leads', lead({ source: 'c-NEWSPAPER' }))?.source).toBe('Walk-in')
  })

  // Task kinds and statuses are admin lists (plan R5): custom ids are kept, anything else is not.
  it('task kind takes an admin-added id only', () => {
    expect(load('tasks', task({ kind: 'c-webinar' }))?.kind).toBe('c-webinar')
    expect(load('tasks', task({ kind: 'webinar' }))?.kind).not.toBe('webinar')
  })

  it('task status takes an admin-added id only', () => {
    expect(load('tasks', task({ status: 'c-parked' }))?.status).toBe('c-parked')
    expect(load('tasks', task({ status: 'parked' }))?.status).not.toBe('parked')
  })

  it('payment status is not an editable list either: a custom id is not accepted', () => {
    expect(load('payments', payment({ status: 'c-partial' }))?.status).not.toBe('c-partial')
  })
})

describe('lead registrations (server-written)', () => {
  const lead = (extra: Record<string, unknown>) => ({ id: 'L1', name: 'A', phone: '9876543210', ...extra })
  it('keeps clean entries, drops junk and caps the list', () => {
    const doc = LEADS_STORE.fromRemote({ added: [lead({ registrations: [{ at: '2026-12-01T00:00:00Z', source: 'Website', campaign: 'winter' }, { source: 'no date' }, 'x', null] })] })
    expect((doc.added[0] as Record<string, unknown>).registrations).toEqual([{ at: '2026-12-01T00:00:00Z', source: 'Website', campaign: 'winter', button: '' }])
    const many = Array.from({ length: 80 }, (_, index) => ({ at: `2026-12-01T00:00:${String(index % 60).padStart(2, '0')}Z` }))
    expect(((LEADS_STORE.fromRemote({ added: [lead({ registrations: many })] }).added[0] as Record<string, unknown>).registrations as unknown[]).length).toBe(50)
  })
  it('a lead without registrations has none', () => {
    expect(LEADS_STORE.fromRemote({ added: [lead({})] }).added[0]).not.toHaveProperty('registrations')
  })
})
