import { describe, expect, it } from 'vitest'
import {
  buildDirectWalkins,
  buildDocuments,
  buildEmpanelments,
  buildMetaFresh,
  buildSoldUnits,
  buildSushmaLeads,
  mapCallOutcome,
  mapConfig,
  mergeLeads,
  normaliseExecName,
  normalisePhone,
  parseBudget,
  parseSheetDate,
  stableId,
  STATUS_IDS,
} from '../regal-park-parse.mjs'

// Synthetic numbers only; 98765xxxxx is a fake mobile range for tests.
const PHONE_A = '9876500001'
const PHONE_B = '9876500002'
const NOW = '2026-12-16'

describe('normalisePhone', () => {
  it.each([
    ['float cell', 9876500001.0],
    ['integer cell', 9876500001],
    ['plain string', '9876500001'],
    ['+91 with spaces', '+91 98765 00001'],
    ['91 prefix without plus', '919876500001'],
    ['leading zero trunk prefix', '09876500001'],
    ['dashes', '98765-00001'],
  ])('%s → valid 10 digits', (_label, input) => {
    expect(normalisePhone(input)).toEqual({ phone: PHONE_A, valid: true })
  })

  it("string with Excel float suffix '9876500001.0' → valid 10 digits", () => {
    expect(normalisePhone('9876500001.0')).toEqual({ phone: PHONE_A, valid: true })
  })

  it('9 digits → invalid, digits kept', () => {
    expect(normalisePhone('987650000')).toEqual({ phone: '987650000', valid: false })
  })

  it('11 digits without leading zero → invalid', () => {
    expect(normalisePhone('98765000011').valid).toBe(false)
  })

  it('10 digits starting below 6 → invalid', () => {
    expect(normalisePhone('5876500001').valid).toBe(false)
  })

  it.each([null, undefined, '', '   ', 'n/a'])('empty-ish %j → invalid empty phone', input => {
    expect(normalisePhone(input)).toEqual({ phone: '', valid: false })
  })
})

describe('parseSheetDate', () => {
  it('Date object', () => {
    expect(parseSheetDate(new Date(Date.UTC(2026, 10, 13)))).toBe('2026-11-13')
  })

  it('invalid Date object → null', () => {
    expect(parseSheetDate(new Date('nope'))).toBeNull()
  })

  it('Excel serial', () => {
    expect(parseSheetDate(46339)).toBe('2026-11-13')
    expect(parseSheetDate(45000)).toBe('2023-03-15')
  })

  it('serial range is exclusive at both ends', () => {
    expect(parseSheetDate(20000)).toBeNull()
    expect(parseSheetDate(20001)).not.toBeNull()
    expect(parseSheetDate(80000)).toBeNull()
  })

  it("typo year '13/11/0226' → 2026-11-13", () => {
    expect(parseSheetDate('13/11/0226')).toBe('2026-11-13')
  })

  it("double slash '13/12//2026' → 2026-12-13", () => {
    expect(parseSheetDate('13/12//2026')).toBe('2026-12-13')
  })

  it('other separators and two-digit year', () => {
    expect(parseSheetDate('13.11.2026')).toBe('2026-11-13')
    expect(parseSheetDate('1/2/26')).toBe('2026-02-01')
  })

  it('ISO strings', () => {
    expect(parseSheetDate('2026-11-13')).toBe('2026-11-13')
    expect(parseSheetDate('2026-11-13T10:00:00')).toBe('2026-11-13')
  })

  it("impossible day '31/02/2026' → null", () => {
    expect(parseSheetDate('31/02/2026')).toBeNull()
  })

  it('month 13 and day 0 → null', () => {
    expect(parseSheetDate('01/13/2026')).toBeNull()
    expect(parseSheetDate('00/12/2026')).toBeNull()
  })

  it("year '0199' is not a recognisable typo and must not be 'fixed' to 2099", () => {
    expect(parseSheetDate('13/11/0199')).toBeNull()
  })

  it('pre-2000 four-digit year → null', () => {
    expect(parseSheetDate('13/11/1999')).toBeNull()
  })

  it.each([null, undefined, '', 'tomorrow', 'NA'])('%j → null', input => {
    expect(parseSheetDate(input)).toBeNull()
  })
})

describe('parseBudget (lower bound, rupees)', () => {
  it.each([
    ['2 cr', 2e7],
    ['1.7 - 2 CR', 1.7e7],
    ['3.5 to 3.6', 3.5e7],
    ['4.5cr', 4.5e7],
    ['2 crores', 2e7],
    ['80 L', 8e6],
    ['80L', 8e6],
    ['250 lakh', 2.5e7],
    ['1.5 lakhs', 1.5e5],
    ['12000000', 1.2e7],
    ['₹1,20,00,000', 1.2e7],
    ['below_5_cr', 5e7],
  ])('%j → %d', (input, rupees) => {
    expect(parseBudget(input).rupees).toBe(rupees)
  })

  it('numeric cell is unitless', () => {
    expect(parseBudget(2.5)).toEqual({ rupees: 2.5e7, raw: '2.5' })
    expect(parseBudget(15000000).rupees).toBe(1.5e7)
  })

  it('unitless boundaries: 20 is crore, 20.5/21 are lakh, 999 lakh, 1000 rupees', () => {
    expect(parseBudget('20').rupees).toBe(2e8)
    expect(parseBudget('20.5').rupees).toBe(2.05e6)
    expect(parseBudget('21').rupees).toBe(2.1e6)
    expect(parseBudget('999').rupees).toBe(9.99e7)
    expect(parseBudget('1000').rupees).toBe(1000)
  })

  it.each([['', ''], [null, ''], [undefined, ''], ['TBD', 'TBD']])('%j → undefined with raw', (input, raw) => {
    expect(parseBudget(input)).toEqual({ rupees: undefined, raw })
  })
})

describe('mapCallOutcome', () => {
  it.each([
    ['Swich off', 'pre-not-reachable'],
    ['Swift Off', 'pre-not-reachable'],
    ['Switch Off', 'pre-not-reachable'],
    ['switched off', 'pre-not-reachable'],
    ['Disconecting the call', 'pre-not-reachable'],
    ['Diconnected', 'pre-not-reachable'],
    ['Busy', 'pre-not-reachable'],
    ['Not reachable', 'pre-not-reachable'],
    ['Not intrested', 'pre-not-interested'],
    ['Cx is not intrested', 'pre-not-interested'],
    ['NOT INTERESTED', 'pre-not-interested'],
    ['RNR', 'pre-rnr'],
    ['Ringing', 'pre-rnr'],
    ['False Enquiry', 'pre-false-enquiry'],
    ['Wrong number', 'pre-false-enquiry'],
    ['Unqualified', 'pre-false-enquiry'],
    ['call back', 'pre-callback'],
    ['Call me later', 'pre-callback'],
    ['Interested', 'pre-interested'],
  ])('%j → %s', (input, expected) => {
    expect(mapCallOutcome(input)).toBe(expected)
  })

  it("'He is interested but not now' is interested, not caught by the 'not' negative", () => {
    expect(mapCallOutcome('He is interested but not now')).toBe('pre-interested')
  })

  it('every mapped id is a known status', () => {
    for (const input of ['Busy', 'RNR', 'call back', 'Interested', 'False', 'Not interested']) expect(STATUS_IDS.has(mapCallOutcome(input))).toBe(true)
  })

  it.each([null, undefined, '', '   ', 'site visit done?'])('%j → undefined', input => {
    expect(mapCallOutcome(input)).toBeUndefined()
  })
})

describe('mapConfig', () => {
  it.each([
    ['4 BHK', '4BHK'],
    ['3bhk', '3BHK'],
    ['villa', 'Villa'],
    ['Independent Villa', 'Villa'],
    ['plot', 'Plot'],
  ])('%j → %s', (input, expected) => {
    expect(mapConfig(input)).toBe(expected)
  })

  it.each(['5BHK', '3 BHK / 4 BHK', 'penthouse', '', null, undefined])('%j → undefined', input => {
    expect(mapConfig(input)).toBeUndefined()
  })

  it('unmatched configuration is kept as a remark, lead config blank (not Plot)', () => {
    const [item] = buildSushmaLeads([{ _row: 2, 'client name': 'Test A', 'phone number': PHONE_A, configuration: '5BHK duplex' }], NOW)
    expect(item.lead.config).toBe('')
    expect(item.remarks.map(remark => remark.text)).toContain('Configuration: 5BHK duplex')
  })
})

describe('stableId', () => {
  it('is deterministic and prefix-scoped', () => {
    expect(stableId('L-RP', `phone:${PHONE_A}`)).toBe(stableId('L-RP', `phone:${PHONE_A}`))
    expect(stableId('L-RP', `phone:${PHONE_A}`)).toMatch(/^L-RP-[0-9a-f]{10}$/)
    expect(stableId('L-RP', `phone:${PHONE_A}`)).not.toBe(stableId('L-RP', `phone:${PHONE_B}`))
  })

  it('joins parts with a separator', () => {
    expect(stableId('X', 'a', 'b')).not.toBe(stableId('X', 'ab'))
  })
})

const candidate = (overrides, remarks = []) => ({
  key: `phone:${PHONE_A}`,
  lead: { name: '', phone: PHONE_A, email: '', source: 'Meta', budget: 0, config: '', project: 'x', status: 'pre-fresh', exec: '', city: '', created: `${NOW}T00:00:00.000Z`, ...overrides },
  remarks,
})

describe('mergeLeads', () => {
  it('same phone across Meta + Walk-in → one lead: Walk-in source, earliest created, union of tagged remarks, sales status', () => {
    const meta = buildMetaFresh([{ _row: 2, created_time: '2026-10-01', full_name: 'Test Person', phone_number: `+91 ${PHONE_A}`, email: 'T@Example.com', lead_status: 'Interested', remarks: 'asked for brochure' }], NOW)
    const walk = buildDirectWalkins([{ _row: 2, date: '05/11/2026', name: 'Test P.', mobile: Number(PHONE_A), 'remarks 1': 'liked corner plot' }], NOW)
    const merged = mergeLeads([...meta, ...walk])
    expect(merged).toHaveLength(1)
    const [{ lead, remarks }] = merged
    expect(lead.source).toBe('Walk-in')
    expect(lead.created).toBe('2026-10-01T00:00:00.000Z')
    expect(lead.status).toBe('sm-fresh-visit-done')
    expect(lead.name).toBe('Test P.')
    expect(lead.email).toBe('t@example.com')
    expect(lead.id).toBe(stableId('L-RP', `phone:${PHONE_A}`))
    expect(remarks).toEqual([
      { sheet: 'Meta Fresh Nov24', date: '2026-10-01', text: 'asked for brochure' },
      { sheet: 'Direct Walk IN', date: '2026-11-05', text: 'liked corner plot' },
    ])
  })

  it('source precedence CP > Walk-in > IVR > Meta regardless of input order', () => {
    const [{ lead }] = mergeLeads([candidate({ source: 'Meta' }), candidate({ source: 'IVR' }), candidate({ source: 'Channel Partner' }), candidate({ source: 'Walk-in' })])
    expect(lead.source).toBe('Channel Partner')
  })

  it('higher pre-sales status wins', () => {
    expect(mergeLeads([candidate({ status: 'pre-interested' }), candidate({ status: 'pre-fresh' })])[0].lead.status).toBe('pre-interested')
    expect(mergeLeads([candidate({ status: 'pre-fresh' }), candidate({ status: 'pre-interested' })])[0].lead.status).toBe('pre-interested')
  })

  it('any sales status beats any pre-sales status', () => {
    const merged = mergeLeads([candidate({ status: 'pre-not-interested', source: 'Channel Partner' }), candidate({ status: 'sm-sv-scheduled', source: 'Meta' })])
    expect(merged[0].lead.status).toBe('sm-sv-scheduled')
  })

  it('blank fields on the winning source are filled from others', () => {
    const [{ lead }] = mergeLeads([candidate({ source: 'Walk-in', email: '' }), candidate({ source: 'Meta', email: 'meta@example.com', budget: 2e7 })])
    expect(lead.email).toBe('meta@example.com')
    expect(lead.budget).toBe(2e7)
  })

  it('different phones stay separate; invalid phones are never merged together', () => {
    const invalid = buildDirectWalkins([{ _row: 2, name: 'No Phone A' }, { _row: 3, name: 'No Phone B' }], NOW)
    const merged = mergeLeads([candidate({}), { ...candidate({ phone: PHONE_B }), key: `phone:${PHONE_B}` }, ...invalid])
    expect(merged).toHaveLength(4)
    expect(new Set(merged.map(item => item.lead.id)).size).toBe(4)
  })

  it('empty input → empty output', () => {
    expect(mergeLeads([])).toEqual([])
  })
})

describe('buildSoldUnits', () => {
  it('keeps SOLD rows with id U-RP-<plot>, skips non-sold and blank plots', () => {
    const units = buildSoldUnits([
      [null, 1, '101', 'SOLD', 'Agent One'],
      [null, 2, '102', 'Available'],
      [null, 3, null, 'SOLD'],
      [null, 4, 7, 'sold'],
    ])
    expect(units.map(unit => unit.id)).toEqual(['U-RP-101', 'U-RP-7'])
    expect(units[0]).toMatchObject({ unitNo: '101', status: 'Sold', config: 'Plot', soldBy: 'Agent One' })
    expect(units[1]).not.toHaveProperty('soldBy')
  })

  it('duplicate plot collapses to one unit', () => {
    expect(buildSoldUnits([[null, 1, '101', 'SOLD', 'A'], [null, 2, '101', 'SOLD', 'B']])).toHaveLength(1)
  })

  it('empty matrix → no units', () => {
    expect(buildSoldUnits([])).toEqual([])
  })
})

describe('buildEmpanelments', () => {
  const newCp = { _row: 2, date: '01/11/2026', name: 'Cp Person', 'company name': 'Test Realty', mobile: PHONE_A, 'e mail': 'CP@Example.com' }

  it("'New CP Walk IN' rows → Applied applicants", () => {
    const [record] = buildEmpanelments({ newCpWalkin: [newCp] }, NOW)
    expect(record).toMatchObject({ firm: 'Test Realty', status: 'Applied', reviewedBy: '', reviewedAt: 0, email: 'cp@example.com', phone: PHONE_A })
    expect(record.id).toBe(stableId('EMP-RP', `phone:${PHONE_A}`))
  })

  it('dedupe by phone keeps the higher status, whichever sheet comes first', () => {
    const done = { _row: 2, 'cp name': 'Cp Person', 'cp company': 'Test Realty', contact: PHONE_A, empanelment: 'Done' }
    const records = buildEmpanelments({ newCpWalkin: [newCp], empanelment: [done] }, NOW)
    expect(records).toHaveLength(1)
    expect(records[0].status).toBe('Empanelled')
    expect(records[0].email).toBe('cp@example.com')

    const active = { _row: 2, spoc: `Cp Person - ${PHONE_A}`, 'cp firm': 'Test Realty', status: 'Active' }
    const surumi = { _row: 2, 'cp name': 'Cp Person', 'cp company': 'Test Realty', 'contact no.': PHONE_A }
    const reversed = buildEmpanelments({ kalpajit: [active], surumi: [surumi] }, NOW)
    expect(reversed).toHaveLength(1)
    expect(reversed[0].status).toBe('Empanelled')
  })

  it('rows without firm or contact are dropped; missing sheets are fine', () => {
    expect(buildEmpanelments({ newCpWalkin: [{ _row: 2, mobile: PHONE_B }] }, NOW)).toEqual([])
    expect(buildEmpanelments({}, NOW)).toEqual([])
  })
})

const workbook = () => ({
  'Direct Walk IN': [
    ['Date', 'Name', 'Mobile', 'Remarks 1', 'Remarks'],
    ['05/11/2026', 'Test P.', Number(PHONE_A), 'liked corner plot', 'Busy'],
  ],
  'Meta Fresh Nov24': [
    ['created_time', 'full_name', 'phone_number', 'email', 'lead_status', 'remarks', 'what_is_your_comfortable_budget_range?'],
    ['2026-10-01', 'Test Person', `+91 ${PHONE_A}`, 't@example.com', 'Interested', 'asked for brochure', 'below_5_cr'],
    ['2026-10-02', 'Other Person', PHONE_B, '', '', 'RNR', '2_cr_to_3_cr'],
  ],
  'New CP Walk IN': [
    ['Date', 'Name', 'Company Name', 'Mobile', 'E mail', 'Location', 'Remarks'],
    ['01/11/2026', 'Cp Person', 'Test Realty', '9876500003', '', 'Test City', ''],
  ],
  SOLD: [[null, 1, '101', 'SOLD', 'Agent One']],
})

describe('buildDocuments', () => {
  const now = new Date(`${NOW}T08:00:00.000Z`)

  it("merges leads across sheets and turns 'New CP Walk IN' into empanelments, not leads", () => {
    const { documents, stats, activities } = buildDocuments(workbook(), { now })
    expect(stats.leads).toBe(2)
    expect(documents.leads.added.map(lead => lead.phone).sort()).toEqual([PHONE_A, PHONE_B])
    expect(documents.leads.added.some(lead => lead.phone === '9876500003')).toBe(false)
    expect(documents.cp_empanelments.records).toHaveLength(1)
    expect(documents.cp_empanelments.records[0].status).toBe('Applied')
    expect(documents.inventory.added.map(unit => unit.id)).toEqual(['U-RP-101'])
    expect(activities.every(activity => activity.body.startsWith('['))).toBe(true)
    expect(activities.some(activity => activity.body === '[Meta Fresh Nov24 · 2026-10-01] Budget: below 5 cr')).toBe(true)
  })

  it("upper-only Meta budget ('below_5_cr') does not become a lower bound", () => {
    const { documents } = buildDocuments(workbook(), { now })
    const lead = documents.leads.added.find(item => item.phone === PHONE_A)
    expect(lead.budget).toBe(0)
    expect(documents.leads.added.find(item => item.phone === PHONE_B).budget).toBe(2e7)
  })

  it('every lead status is a known id', () => {
    const { documents } = buildDocuments(workbook(), { now })
    for (const lead of documents.leads.added) expect(STATUS_IDS.has(lead.status)).toBe(true)
  })

  it('is pure: same input + now → deep-equal output, input untouched', () => {
    const input = workbook()
    const snapshot = structuredClone(input)
    const first = buildDocuments(input, { now })
    const second = buildDocuments(workbook(), { now })
    expect(second).toEqual(first)
    expect(input).toEqual(snapshot)
  })

  it('empty workbook → empty documents', () => {
    const { stats, documents } = buildDocuments({}, { now })
    expect(stats.leads).toBe(0)
    expect(documents.leads.added).toEqual([])
    expect(documents.inventory.added).toEqual([])
  })
})

describe('normaliseExecName', () => {
  it.each([
    ['  Ravi  ', 'Ravi'],
    ['ravi kumar', 'Ravi Kumar'],
    ['  RAVI   KUMAR ', 'Ravi Kumar'],
    ['Ravi (CP)', ''],
    ['ravi (cp)', ''],
    ['Ravi ( Cp )', ''],
    ['(CP) Ravi', ''],
    ['CP', ''],
    ['Cp', ''],
    ['cp', ''],
    ['Ravi / Amit', 'Ravi'],
    ['Ravi/Amit', 'Ravi'],
    ['Ravi & Amit', 'Ravi'],
    ['Ravi, Amit', 'Ravi'],
    ['Ravi sir', 'Ravi'],
    ['RAVI SIR', 'Ravi'],
    ['Priya madam', 'Priya'],
    ['Priya mam', 'Priya'],
    ['Nishant', 'Nishanth'],
    ['nishant', 'Nishanth'],
    ['NISHANT sir', 'Nishanth'],
    ['Nishanth', 'Nishanth'],
    ['Yeshas', 'Yeshas'],
    ['yeshas', 'Yeshas'],
  ])('%j → %j', (input, expected) => {
    expect(normaliseExecName(input)).toBe(expected)
  })

  it('honorific before a separator is stripped from the first name', () => {
    expect(normaliseExecName('Ravi sir / Amit')).toBe('Ravi')
    expect(normaliseExecName('Priya madam & Amit')).toBe('Priya')
  })

  it("'sir'/'mam' inside a word or as a leading word is kept", () => {
    expect(normaliseExecName('Sirisha')).toBe('Sirisha')
    expect(normaliseExecName('Mamta')).toBe('Mamta')
    expect(normaliseExecName('Ravi Siraj')).toBe('Ravi Siraj')
  })

  it("'cp' only counts bare or in parentheses, not inside a name", () => {
    expect(normaliseExecName('Cpatil')).toBe('Cpatil')
    expect(normaliseExecName('Cp sir')).toBe('')
  })

  it.each([null, undefined, '', '   '])('%j → empty string', input => {
    expect(normaliseExecName(input)).toBe('')
  })

  it('is applied to exec, calledBy and visitHandledBy on leads', () => {
    const [item] = buildDirectWalkins([{ _row: 2, name: 'Test A', mobile: PHONE_A, 'visit handled': 'nishant sir', 'called by': 'RAVI / Amit' }], NOW)
    expect(item.lead).toMatchObject({ exec: 'Nishanth', visitHandledBy: 'Nishanth', calledBy: 'Ravi' })
  })

  it('a CP-tagged caller is dropped rather than stored as a name', () => {
    const [item] = buildDirectWalkins([{ _row: 2, name: 'Test A', mobile: PHONE_A, 'visit handled': 'Ravi (CP)', 'called by': 'cp' }], NOW)
    expect(item.lead.exec).toBe('')
    expect(item.lead.visitHandledBy).toBeUndefined()
    expect(item.lead.calledBy).toBeUndefined()
  })

  it('is applied to soldBy on sold units; CP-tagged seller omits the field', () => {
    const units = buildSoldUnits([[null, 1, '101', 'SOLD', 'yeshas sir'], [null, 2, '102', 'SOLD', 'Ravi (cp)']])
    expect(units[0].soldBy).toBe('Yeshas')
    expect(units[1]).not.toHaveProperty('soldBy')
  })
})
