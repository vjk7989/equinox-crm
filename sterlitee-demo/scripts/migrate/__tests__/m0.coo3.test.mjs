import { describe, expect, it, vi } from 'vitest'
import { fromFields } from '../lib.mjs'
import { buildExecMap, buildPlan, normaliseUnitNo, parseExecCsv, phoneKey } from '../m0-collections.mjs'
import { normaliseUnitNo as m3Normalise } from '../m3-units-deals.mjs'

vi.mock('firebase/firestore', () => ({}))
vi.mock('../../../src/firebase', () => ({ db: {} }))

// M0 edge cases: ids, unit normalisation parity, exec map, phoneKey, created Timestamp, 51/52 merge, skip/overwrite.
const NOW = new Date('2026-12-18T00:00:00Z')
const wrap = added => ({ doc: { added, updated: {}, removed: [] } })
const empty = () => ({ leads: wrap([]), deals: wrap([]), visits: wrap([]), tasks: wrap([]), payments: wrap([]), inventory: wrap([]), access: { doc: { users: [] } } })
const writeMap = writes => Object.fromEntries(writes.map(w => [w.update.name.split('/documents/')[1], w.update.fields]))
const plain = writes => Object.fromEntries(Object.entries(writeMap(writes)).map(([path, fields]) => [path, fromFields(fields)]))

describe('M0 unit normalisation parity with src', () => {
  const samples = ['51/52', '51 & 52', '51&52', 'V 1/2', 'A-12', '  7 ', 'Villa 9', '12 / 13', 'ABC&D/E']
  it.each(samples)('%j: m0, m3 and src agree', async sample => {
    const { normaliseUnitNo: srcNormalise } = await import('../../../src/data/crmCollections')
    expect(normaliseUnitNo(sample)).toBe(srcNormalise(sample))
    expect(m3Normalise(sample)).toBe(normaliseUnitNo(sample))
  })
  it('51/52 and "51 & 52" share one doc id', () => expect(normaliseUnitNo('51/52')).toBe(normaliseUnitNo('51 & 52')))
})

describe('M0 phoneKey', () => {
  it.each([['+91 98765-43210', '9876543210'], ['09876543210', '9876543210'], ['919876543210', '9876543210'], ['123', '123'], [undefined, ''], [null, ''], [9876543210, '9876543210']])('%j -> %j', (raw, key) => expect(phoneKey(raw)).toBe(key))

  it('leads get phoneKey written', () => {
    const plan = buildPlan({ ...empty(), leads: wrap([{ id: 'L1', name: 'A', phone: '+91 98765 43210', created: '2026-01-01' }]) }, {}, { now: NOW })
    expect(plain(plan.writes)['crm_leads/L1'].phoneKey).toBe('9876543210')
  })
})

describe('M0 exec map', () => {
  const access = { doc: { users: [{ name: 'Sushma K', email: 'Sushma@X.com' }, { name: 'Twin', email: 'a@x.com' }, { name: ' TWIN ', email: 'b@x.com' }] } }

  it('case/space-insensitive name match, email lower-cased', () => {
    const map = buildExecMap(access)
    expect(map.get('sushma k')).toBe('sushma@x.com')
  })

  it('the same name for two emails is ambiguous -> lead unassigned', () => {
    const plan = buildPlan({ ...empty(), access, leads: wrap([{ id: 'L1', name: 'A', exec: 'twin', created: '2026-01-01' }]) }, {}, { now: NOW })
    expect(plain(plan.writes)['crm_leads/L1'].execEmail).toBe('')
    expect(plan.report.unassignedLeads.map(item => item.id)).toEqual(['L1'])
  })

  it('the same name twice with the same email is not ambiguous', () => {
    const map = buildExecMap({ doc: { users: [{ name: 'Ravi', email: 'r@x.com' }, { name: 'ravi', email: 'R@x.com' }] } })
    expect(map.get('ravi')).toBe('r@x.com')
  })

  it('CSV overrides resolve an ambiguous name, matched case/space-insensitively', () => {
    const rows = parseExecCsv('name,email\r\n"  Twin  ", B@X.com \n')
    const plan = buildPlan({ ...empty(), access, leads: wrap([{ id: 'L1', name: 'A', exec: 'TWIN', created: '2026-01-01' }]) }, {}, { now: NOW, csvRows: rows })
    expect(plain(plan.writes)['crm_leads/L1'].execEmail).toBe('b@x.com')
  })

  it('CSV junk rows (header, no @, blank) are ignored', () => {
    expect(parseExecCsv('name,email\n,\nRavi,notanemail\n\nMeera,m@x.com')).toEqual([['Meera', 'm@x.com']])
  })

  it('empty or missing access doc: no crash, only the owner is known', () => {
    expect(() => buildExecMap(undefined)).not.toThrow()
    expect(buildExecMap(null).get('admin')).toBe('info@sterlitee.com')
  })
})

describe('M0 ids and created', () => {
  it('doc ids are the record ids; units use the normalised unitNo', () => {
    const plan = buildPlan({ ...empty(), leads: wrap([{ id: 'L-77', name: 'A', created: '2026-01-01' }]), inventory: wrap([{ id: 'U-RP-51', unitNo: '51 & 52', status: 'Sold' }]) }, {}, { now: NOW })
    expect(Object.keys(writeMap(plan.writes)).sort()).toEqual(['crm_leads/L-77', 'crm_units/51-52'])
  })

  it('created is written as a Firestore timestamp, from the record when valid', () => {
    const plan = buildPlan({ ...empty(), leads: wrap([{ id: 'L1', name: 'A', created: '2026-01-02T03:04:05.000Z' }]) }, {}, { now: NOW })
    expect(writeMap(plan.writes)['crm_leads/L1'].created).toEqual({ timestampValue: '2026-01-02T03:04:05.000Z' })
  })

  it('missing created falls back to now and is reported', () => {
    const plan = buildPlan({ ...empty(), leads: wrap([{ id: 'L1', name: 'A' }]) }, {}, { now: NOW })
    expect(writeMap(plan.writes)['crm_leads/L1'].created).toEqual({ timestampValue: NOW.toISOString() })
    expect(plan.report.missingCreated).toEqual([{ collection: 'crm_leads', id: 'L1' }])
  })

  it('the old id field is not copied into the document body', () => {
    const plan = buildPlan({ ...empty(), leads: wrap([{ id: 'L1', name: 'A', created: '2026-01-01' }]) }, {}, { now: NOW })
    expect('id' in plain(plan.writes)['crm_leads/L1']).toBe(false)
  })
})

describe('M0 51/52 merge', () => {
  const units = [
    { id: 'U-51-52', unitNo: '51/52', status: 'Sold', plotArea: 0, facing: '', dealId: 'D-1', dimension: '' },
    { id: 'U-51&52', unitNo: '51 & 52', status: 'Available', plotArea: 1492, facing: 'East', dealId: 'D-other', dimension: '40 X 60', project: 'RP' },
  ]
  const run = list => buildPlan({ ...empty(), inventory: wrap(list) }, {}, { now: NOW })

  it('one unit written, keeping the Sold row status and its link', () => {
    const plan = run(units)
    const docs = plain(plan.writes)
    expect(Object.keys(docs)).toEqual(['crm_units/51-52'])
    expect(docs['crm_units/51-52'].status).toBe('Sold')
    expect(docs['crm_units/51-52'].dealId).toBe('D-1')
  })

  it('empty/zero fields come from the duplicate: area 1492, facing, dimension, project', () => {
    const doc = plain(run(units).writes)['crm_units/51-52']
    expect(doc).toMatchObject({ plotArea: 1492, facing: 'East', dimension: '40 X 60', project: 'RP' })
  })

  it('order does not matter: Sold still wins when listed second', () => {
    const doc = plain(run([...units].reverse()).writes)['crm_units/51-52']
    expect(doc.status).toBe('Sold')
    expect(doc.dealId).toBe('D-1')
  })

  it('reported as a duplicate with the merged fields', () => {
    const [dup] = run(units).report.duplicateUnits
    expect(dup.docId).toBe('51-52')
    expect(dup.written).toBe('U-51-52')
    expect(dup.mergedFields.sort()).toEqual(['dimension', 'facing', 'plotArea', 'project'])
  })

  it('a unit without unitNo is skipped, not written as an empty id', () => {
    const plan = run([{ id: 'U-x', unitNo: '', status: 'Available' }])
    expect(plan.writes).toEqual([])
  })
})

describe('M0 skip existing unless --overwrite-existing', () => {
  const shared = () => ({ ...empty(), leads: wrap([{ id: 'L1', name: 'A', created: '2026-01-01' }, { id: 'L2', name: 'B', created: '2026-01-01' }]), inventory: wrap([{ id: 'u', unitNo: '51/52', status: 'Sold' }]) })

  it('existing docs are skipped and counted', () => {
    const plan = buildPlan(shared(), { crm_leads: new Set(['L1']), crm_units: new Set(['51-52']) }, { now: NOW })
    expect(Object.keys(writeMap(plan.writes))).toEqual(['crm_leads/L2'])
    expect(plan.report.counts.crm_leads).toEqual({ source: 2, toWrite: 1, existing: 1 })
    expect(plan.report.counts.crm_units.existing).toBe(1)
  })

  it('overwrite writes them again', () => {
    const plan = buildPlan(shared(), { crm_leads: new Set(['L1']), crm_units: new Set(['51-52']) }, { now: NOW, overwrite: true })
    expect(Object.keys(writeMap(plan.writes)).sort()).toEqual(['crm_leads/L1', 'crm_leads/L2', 'crm_units/51-52'])
  })

  it('second run with everything present writes nothing (idempotent)', () => {
    const first = buildPlan(shared(), {}, { now: NOW })
    const present = {}
    for (const path of Object.keys(writeMap(first.writes))) {
      const [collection, id] = path.split('/')
      present[collection] = new Set([...(present[collection] ?? []), id])
    }
    expect(buildPlan(shared(), present, { now: NOW }).writes).toEqual([])
  })
})
