// Edge-case tests for P4-10 serviceLib, P4-11 checklistLib, P4-12 documentLib.
// it.fails marks a confirmed bug; each one names the file:line and the fix.
import { describe, expect, it } from 'vitest'
import {
  DESIGN_CHANGE_TRANSITIONS, canTransitionDesignChange, computeTargetAt, isClosed, shouldEscalate, transitionDesignChange,
} from './serviceLib'
import { addMonthsIst, checklistProgress, dlpEndsOn, warrantyEnds, warrantyEndsOn } from './checklistLib'
import {
  DOCUMENT_KINDS, PLACEHOLDERS, buildValues, fillDocument, formatDateIst, renderDocument, type DocumentContext, type DocumentKind,
} from './documentLib'

const CREATED = '2026-12-01T00:00:00.000Z'
const CREATED_MS = Date.parse(CREATED)

// ---------------------------------------------------------------- P4-10 SLA
describe('P4-10 computeTargetAt: slaHours edges', () => {
  it('fractional hours give minute-precise targets', () => {
    expect(computeTargetAt(CREATED, { slaHours: 1.5 })).toBe('2026-12-01T01:30:00.000Z')
    expect(computeTargetAt(CREATED, { slaHours: 0.25 })).toBe('2026-12-01T00:15:00.000Z')
  })
  it('smallest positive slaHours is accepted', () => {
    expect(computeTargetAt(CREATED, { slaHours: 1 / 3_600_000 })).toBe('2026-12-01T00:00:00.001Z')
  })
  it.each([0, -0, -1, -0.5, NaN, Infinity, -Infinity])('rejects slaHours %s', h => {
    expect(() => computeTargetAt(CREATED, { slaHours: h })).toThrow(/slaHours/)
  })
  it('rejects missing / non-numeric slaHours', () => {
    expect(() => computeTargetAt(CREATED, {} as any)).toThrow(/slaHours/)
    expect(() => computeTargetAt(CREATED, { slaHours: 'abc' as any })).toThrow(/slaHours/)
    expect(() => computeTargetAt(CREATED, { slaHours: null as any })).toThrow(/slaHours/)
  })
  it('numeric-string slaHours from a Firestore form is coerced', () => {
    expect(computeTargetAt(CREATED, { slaHours: '24' as any })).toBe('2026-12-02T00:00:00.000Z')
  })
  it('large but representable slaHours (10 years) works', () => {
    expect(computeTargetAt(CREATED, { slaHours: 24 * 3650 })).toBe('2036-11-28T00:00:00.000Z')
  })
  it('huge slaHours past the Date range throws, never returns a bogus string', () => {
    expect(() => computeTargetAt(CREATED, { slaHours: 1e12 })).toThrow()
    expect(() => computeTargetAt(CREATED, { slaHours: Number.MAX_VALUE })).toThrow()
  })
})

describe('P4-10 computeTargetAt: createdAt forms', () => {
  it('ISO string, Date and millisecond number agree', () => {
    const want = '2026-12-01T04:00:00.000Z'
    expect(computeTargetAt(CREATED, { slaHours: 4 })).toBe(want)
    expect(computeTargetAt(new Date(CREATED), { slaHours: 4 })).toBe(want)
    expect(computeTargetAt(CREATED_MS as any, { slaHours: 4 })).toBe(want)
  })
  it('ISO with IST offset is honoured', () => {
    expect(computeTargetAt('2026-12-01T05:30:00.000+05:30', { slaHours: 1 })).toBe('2026-12-01T01:00:00.000Z')
  })
  it('Firestore-like {seconds} object is rejected (not silently mis-dated)', () => {
    expect(() => computeTargetAt({ seconds: CREATED_MS / 1000, nanoseconds: 0 } as any, { slaHours: 4 })).toThrow(/created/)
  })
  it.each([['empty string', ''], ['junk', 'not a date'], ['invalid Date', new Date('x')], ['undefined', undefined], ['NaN', NaN]])(
    'rejects invalid createdAt: %s', (_l, v) => {
      expect(() => computeTargetAt(v as any, { slaHours: 4 })).toThrow(/created/)
    })
  // BUG serviceLib.ts:10 - new Date(null) is epoch 0, so a missing (null) createdAt gives a 1970 deadline that
  // escalates immediately. Fix: reject null/boolean before parsing, e.g.
  // `if (createdAt == null || typeof createdAt === 'boolean') throw new Error('Invalid created time')`.
  it('rejects null createdAt instead of returning a 1970 deadline', () => {
    expect(() => computeTargetAt(null as any, { slaHours: 4 })).toThrow(/created/)
  })
})

describe('P4-10 shouldEscalate', () => {
  const statuses = [{ name: 'Open' }, { name: 'In progress' }, { name: 'Resolved', closed: true }, { name: 'Withdrawn', closed: true }]
  const target = '2026-12-03T00:00:00.000Z'
  const T = Date.parse(target)
  const req = { targetAt: target, status: 'Open' }

  it('exactly at target: not yet', () => {
    expect(shouldEscalate(req, statuses, new Date(T))).toBe(false)
  })
  it('1 ms before target: no', () => {
    expect(shouldEscalate(req, statuses, new Date(T - 1))).toBe(false)
  })
  it('1 ms after target: yes', () => {
    expect(shouldEscalate(req, statuses, new Date(T + 1))).toBe(true)
  })
  it('closed status from an admin-defined list is honoured (any name flagged closed)', () => {
    expect(shouldEscalate({ ...req, status: 'Resolved' }, statuses, new Date(T + 1))).toBe(false)
    expect(shouldEscalate({ ...req, status: 'Withdrawn' }, statuses, new Date(T + 1))).toBe(false)
    expect(isClosed('Resolved', statuses)).toBe(true)
  })
  it('a status named "Closed" without the closed flag is not closed (the admin flag decides)', () => {
    expect(shouldEscalate({ ...req, status: 'Closed' }, [{ name: 'Closed' }], new Date(T + 1))).toBe(true)
  })
  it('closed:"true" string is not treated as closed (strict flag)', () => {
    expect(isClosed('Done', [{ name: 'Done', closed: 'true' as any }])).toBe(false)
  })
  it('status missing from the list counts as open', () => {
    expect(shouldEscalate({ ...req, status: 'Ghost' }, statuses, new Date(T + 1))).toBe(true)
  })
  it('empty status list: nothing is closed', () => {
    expect(shouldEscalate(req, [], new Date(T + 1))).toBe(true)
  })
  it('already escalated never fires again', () => {
    expect(shouldEscalate({ ...req, escalatedAt: '2026-12-03T00:00:01.000Z' }, statuses, new Date(T + 86_400_000))).toBe(false)
  })
  it('escalatedAt null / undefined still allows the first escalation', () => {
    expect(shouldEscalate({ ...req, escalatedAt: null }, statuses, new Date(T + 1))).toBe(true)
    expect(shouldEscalate({ ...req, escalatedAt: undefined }, statuses, new Date(T + 1))).toBe(true)
  })
  it('no targetAt or an unparsable targetAt: never escalates, never throws', () => {
    expect(shouldEscalate({ status: 'Open' }, statuses, new Date(T + 1))).toBe(false)
    expect(shouldEscalate({ targetAt: '', status: 'Open' }, statuses, new Date(T + 1))).toBe(false)
    expect(shouldEscalate({ targetAt: 'garbage', status: 'Open' }, statuses, new Date(T + 1))).toBe(false)
  })
  it('round-trip: target computed from a fractional SLA escalates 1 ms after', () => {
    const t = computeTargetAt(CREATED, { slaHours: 0.5 })
    const tm = Date.parse(t)
    expect(shouldEscalate({ targetAt: t, status: 'Open' }, statuses, new Date(tm))).toBe(false)
    expect(shouldEscalate({ targetAt: t, status: 'Open' }, statuses, new Date(tm + 1))).toBe(true)
  })
})

// ---------------------------------------------------------------- P4-10 design change
describe('P4-10 design-change transitions', () => {
  const STATES = Object.keys(DESIGN_CHANGE_TRANSITIONS)
  const LEGAL = new Set(['requested>quoted', 'quoted>buyer-approved', 'quoted>rejected', 'buyer-approved>demanded'])

  it('exactly the four legal moves exist', () => {
    let legal = 0
    for (const f of STATES) for (const t of STATES) if (canTransitionDesignChange(f, t)) legal++
    expect(legal).toBe(4)
  })
  for (const f of ['requested', 'quoted', 'buyer-approved', 'rejected', 'demanded']) {
    for (const t of ['requested', 'quoted', 'buyer-approved', 'rejected', 'demanded']) {
      const ok = LEGAL.has(`${f}>${t}`)
      it(`${f} -> ${t} is ${ok ? 'allowed' : 'refused'}`, () => {
        expect(canTransitionDesignChange(f, t)).toBe(ok)
        if (ok) expect(transitionDesignChange(f, t)).toBe(t)
        else expect(() => transitionDesignChange(f, t)).toThrow(/Illegal design-change move/)
      })
    }
  }
  it('terminal states have no exits', () => {
    expect(DESIGN_CHANGE_TRANSITIONS.rejected).toEqual([])
    expect(DESIGN_CHANGE_TRANSITIONS.demanded).toEqual([])
  })
  it('unknown, empty and case-variant states are refused', () => {
    for (const [f, t] of [['draft', 'quoted'], ['requested', 'approved'], ['', ''], ['Requested', 'quoted'], ['requested', 'Quoted'], [' requested', 'quoted']]) {
      expect(canTransitionDesignChange(f, t)).toBe(false)
      expect(() => transitionDesignChange(f, t)).toThrow()
    }
  })
  it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'prototype'])('prototype key %s is refused as from and to', k => {
    expect(canTransitionDesignChange(k, 'quoted')).toBe(false)
    expect(canTransitionDesignChange('requested', k)).toBe(false)
    expect(canTransitionDesignChange(k, k)).toBe(false)
    expect(() => transitionDesignChange(k, 'quoted')).toThrow(/Illegal/)
  })
  it('non-string input does not throw a TypeError', () => {
    expect(canTransitionDesignChange(undefined as any, 'quoted')).toBe(false)
    expect(canTransitionDesignChange(null as any, 'quoted')).toBe(false)
  })
})

// ---------------------------------------------------------------- P4-11 checklist
describe('P4-11 checklistProgress', () => {
  it('empty checklist: 0/0 and pct 0, not NaN', () => {
    const p = checklistProgress([])
    expect(p).toEqual({ done: 0, total: 0, pct: 0 })
    expect(Number.isNaN(p.pct)).toBe(false)
  })
  it('all hidden: behaves like empty', () => {
    expect(checklistProgress([{ hidden: true, done: true }, { hidden: true }])).toEqual({ done: 0, total: 0, pct: 0 })
  })
  it('hidden items that are also done are excluded from done and total', () => {
    expect(checklistProgress([{ done: true }, { done: false }, { hidden: true, done: true }, { hidden: true, done: true }])).toEqual({ done: 1, total: 2, pct: 50 })
  })
  it('rounding at 1/3, 2/3, 1/200 and 199/200', () => {
    expect(checklistProgress([{ done: true }, {}, {}]).pct).toBe(33)
    expect(checklistProgress([{ done: true }, { done: true }, {}]).pct).toBe(67)
    const many = (n: number) => Array.from({ length: 200 }, (_, i) => ({ done: i < n }))
    expect(checklistProgress(many(1)).pct).toBe(1) // 0.5 rounds up
    expect(checklistProgress(many(199)).pct).toBe(100) // 99.5 rounds to 100 even though one item is open
  })
  it('all done: 100', () => {
    expect(checklistProgress([{ done: true }, { done: true }]).pct).toBe(100)
  })
})

describe('P4-11 addMonthsIst month-end clamping', () => {
  it.each([
    ['2027-01-29', 1, '2027-02-28'],
    ['2027-01-30', 1, '2027-02-28'],
    ['2027-01-31', 1, '2027-02-28'],
    ['2028-01-29', 1, '2028-02-29'],
    ['2028-01-30', 1, '2028-02-29'],
    ['2028-01-31', 1, '2028-02-29'],
    ['2028-02-29', 12, '2029-02-28'],
    ['2028-02-29', 48, '2032-02-29'],
    ['2027-03-31', 1, '2027-04-30'],
    ['2026-12-31', 2, '2027-02-28'],
    ['2026-11-30', 3, '2027-02-28'],
    ['2026-12-15', 1, '2027-01-15'],
    ['2026-12-31', 0, '2026-12-31'],
    ['2027-03-31', -1, '2027-02-28'],
    ['2027-01-15', -1, '2026-12-15'],
    ['2027-01-31', -13, '2025-12-31'],
    ['2026-12-20', 120, '2036-12-20'],
    ['2028-02-29', 120, '2038-02-28'],
  ])('%s + %i months = %s', (from, m, want) => {
    expect(addMonthsIst(from, m)).toBe(want)
  })
  it.each([1.5, NaN, Infinity, -0.1])('rejects non-integer months %s', m => {
    expect(() => addMonthsIst('2026-12-20', m)).toThrow(/whole number/)
  })
  it('rejects an invalid instant', () => {
    expect(() => addMonthsIst('junk', 1)).toThrow(/Invalid date/)
    expect(() => addMonthsIst(new Date('x'), 1)).toThrow(/Invalid date/)
  })
  // BUG checklistLib.ts:61-63 - a YYYY-MM-DD string is split without validation, so '2026-13-01' rolls to
  // 2027-01-01 and '2026-02-31' silently becomes 2026-02-28. Fix: after splitting, check
  // `new Date(Date.UTC(y, m-1, d))` round-trips to the same y/m/d and throw 'Invalid date' otherwise.
  it('rejects an impossible date-only string', () => {
    expect(() => addMonthsIst('2026-13-01', 0)).toThrow(/Invalid date/)
  })
  // BUG checklistLib.ts:65 - new Date(null) is epoch 0, so dlpEndsOn(null) (possession date not set) returns a
  // 1970 date instead of failing. Fix: throw 'Invalid date' when input is null/undefined before parsing.
  it('rejects a null possession date', () => {
    expect(() => dlpEndsOn(null as any, 12)).toThrow(/Invalid date/)
  })
})

describe('P4-11 IST day boundary', () => {
  it('18:29:59.999Z is still the same IST day; 18:30Z is the next day', () => {
    expect(addMonthsIst('2027-01-30T18:29:59.999Z', 0)).toBe('2027-01-30')
    expect(addMonthsIst('2027-01-30T18:30:00.000Z', 0)).toBe('2027-01-31')
  })
  it('31 Jan in IST (30 Jan UTC evening) clamps to Feb end', () => {
    expect(dlpEndsOn('2027-01-30T18:30:00.000Z', 1)).toBe('2027-02-28')
    expect(dlpEndsOn('2027-01-30T18:29:59.999Z', 1)).toBe('2027-02-28') // 30 Jan + 1 also clamps
    expect(dlpEndsOn('2027-01-29T18:29:59.999Z', 1)).toBe('2027-02-28')
  })
  it('year end: 31 Dec 18:30Z is 1 Jan IST', () => {
    expect(addMonthsIst('2026-12-31T18:30:00.000Z', 0)).toBe('2027-01-01')
    expect(addMonthsIst('2026-12-31T18:29:59.999Z', 0)).toBe('2026-12-31')
  })
  it('Date object and ms number agree with ISO', () => {
    const iso = '2027-01-30T18:30:00.000Z'
    expect(addMonthsIst(new Date(iso), 1)).toBe('2027-02-28')
    expect(addMonthsIst(Date.parse(iso) as any, 0)).toBe('2027-01-31')
  })
  it('date-only string is taken as an IST date, not shifted', () => {
    expect(dlpEndsOn('2027-01-31', 12)).toBe('2028-01-31')
  })
})

describe('P4-11 warranty ends', () => {
  it('per-item end; 0, missing, negative, fractional and junk months are skipped', () => {
    const out = warrantyEnds([
      { id: 'pump', warrantyMonths: 12 },
      { id: 'zero', warrantyMonths: 0 },
      { id: 'missing' },
      { id: 'neg', warrantyMonths: -6 },
      { id: 'frac', warrantyMonths: 1.5 },
      { id: 'nan', warrantyMonths: NaN },
      { id: 'str', warrantyMonths: '24' as any },
      { id: 'junk', warrantyMonths: 'abc' as any },
    ], '2027-01-31')
    expect(out).toEqual({ pump: '2028-01-31', str: '2029-01-31' })
  })
  it('empty item list gives {}', () => {
    expect(warrantyEnds([], '2027-01-31')).toEqual({})
  })
  it('month-end clamp per item and IST boundary on the possession instant', () => {
    expect(warrantyEnds([{ id: 'a', warrantyMonths: 1 }], '2027-01-30T18:30:00.000Z')).toEqual({ a: '2027-02-28' })
    expect(warrantyEndsOn('2028-02-29', 12)).toBe('2029-02-28')
  })
  it('a 0-month warrantyEndsOn is the start date itself', () => {
    expect(warrantyEndsOn('2027-01-31', 0)).toBe('2027-01-31')
  })
})

// ---------------------------------------------------------------- P4-12 documents
const NOW = new Date('2026-12-20T10:00:00.000Z')
const fullCtx = (over: Partial<DocumentContext> = {}): DocumentContext => ({
  entity: { name: 'Sterlitee Homes', address: '1 Main Rd' },
  project: { name: 'Regal Park' },
  customer: { applicants: [{ name: 'Asha' }] },
  unit: { no: 'V-12' },
  booking: { number: 'BK-001', bookedOn: '2026-12-20', agreedValuePaise: 12345650, possessionOn: '2027-06-01', dlpEndsOn: '2032-06-01' },
  demand: { number: 'D-1', amountPaise: 5000000, dueOn: '2027-01-05', gstPaise: 250000 },
  receipt: { number: 'R-9', amountPaise: 100, mode: 'UPI', reference: 'UTR1', receivedOn: '2026-12-31T20:00:00.000Z', taxablePaise: 95000, cgstPaise: 2500, sgstPaise: 2500 },
  designChange: { request: 'Extra balcony', quotePaise: 250000 },
  now: NOW,
  ...over,
})
const tokens = (kind: DocumentKind) => PLACEHOLDERS[kind].map(k => `{{${k}}}`).join('\n')

describe('P4-12 PLACEHOLDERS coverage', () => {
  it('six kinds are exported', () => {
    expect([...DOCUMENT_KINDS].sort()).toEqual(['allotment', 'booking-confirmation', 'demand', 'design-change-quote', 'possession', 'receipt'])
  })
  it.each(DOCUMENT_KINDS)('%s: buildValues keys == PLACEHOLDERS[kind], every one filled with full data', kind => {
    const v = buildValues(kind, fullCtx())
    expect(Object.keys(v).sort()).toEqual([...PLACEHOLDERS[kind]].sort())
    for (const k of PLACEHOLDERS[kind]) expect(v[k], k).not.toBe('')
    const { text } = renderDocument(kind, tokens(kind), fullCtx())
    expect(text).not.toMatch(/\{\{/)
  })
  it.each(DOCUMENT_KINDS)('%s: covers entity, project, booking, applicants and unit', kind => {
    for (const k of ['entity.name', 'entity.address', 'project.name', 'customer.name', 'applicants', 'unit.no', 'booking.number', 'date']) {
      expect(PLACEHOLDERS[kind]).toContain(k)
    }
  })
  it('demand and receipt kinds carry their own fields', () => {
    expect(PLACEHOLDERS.demand).toEqual(expect.arrayContaining(['amount', 'dueOn', 'demand.number']))
    expect(PLACEHOLDERS.receipt).toEqual(expect.arrayContaining(['amount', 'receipt.number', 'receipt.mode', 'receipt.reference', 'receipt.date']))
  })
  it('no duplicates in any kind', () => {
    for (const k of DOCUMENT_KINDS) expect(new Set(PLACEHOLDERS[k]).size).toBe(PLACEHOLDERS[k].length)
  })
  it('a placeholder from another kind stays visible (e.g. receipt.number in a demand)', () => {
    expect(renderDocument('demand', 'R {{receipt.number}} D {{demand.number}}', fullCtx()).text).toBe('R {{receipt.number}} D D-1')
  })
  it('amount picks the kind-specific source', () => {
    expect(buildValues('demand', fullCtx()).amount).toBe('Rs. 50,000.00')
    expect(buildValues('receipt', fullCtx()).amount).toBe('Rs. 1.00')
    expect(buildValues('design-change-quote', fullCtx()).amount).toBe('Rs. 2,500.00')
  })
})

describe('P4-12 fillDocument placeholder syntax', () => {
  const v = { 'customer.name': 'Asha', 'unit.no': 'V-12', date: '20 Dec 2026' }
  it('repeated placeholder is filled everywhere', () => {
    expect(fillDocument('{{customer.name}}, {{customer.name}} and {{ customer.name }}', v)).toBe('Asha, Asha and Asha')
  })
  it('extra spaces, tabs and newlines inside braces are allowed', () => {
    expect(fillDocument('{{ customer.name }}|{{\tunit.no\t}}|{{\n date \n}}', v)).toBe('Asha|V-12|20 Dec 2026')
  })
  it('spaces around the dot are not a match and stay visible', () => {
    expect(fillDocument('{{customer . name}}', v)).toBe('{{customer . name}}')
  })
  it('a longer dotted name is not matched by its prefix', () => {
    expect(fillDocument('{{customer.name.first}} {{unit.no2}}', v)).toBe('{{customer.name.first}} {{unit.no2}}')
  })
  it('nested placeholder: inner filled once, outer braces left as visible text, no throw', () => {
    expect(fillDocument('{{ {{customer.name}} }}', v)).toBe('{{ Asha }}')
    expect(fillDocument('{{customer.{{unit.no}}}}', v)).toBe('{{customer.V-12}}')
  })
  it('unknown placeholders stay visible, dotted or not', () => {
    expect(fillDocument('{{foo}} {{foo.bar}} {{ unknown.key }} {{customer.name}}', v)).toBe('{{foo}} {{foo.bar}} {{ unknown.key }} Asha')
  })
  it('empty values keep the original token visible, spacing included', () => {
    expect(fillDocument('Dear {{ customer.name }}, unit {{unit.no}}', { 'customer.name': '', 'unit.no': '' })).toBe('Dear {{ customer.name }}, unit {{unit.no}}')
  })
  it('values containing {{...}} are inserted literally, never filled twice', () => {
    const out = fillDocument('{{customer.name}} / {{unit.no}}', { 'customer.name': '{{unit.no}} {{zzunitNo}} {{date}}', 'unit.no': 'V-12' })
    expect(out).toBe('{{unit.no}} {{zzunitNo}} {{date}} / V-12')
  })
  it('$-patterns in values are not treated as replacement patterns', () => {
    expect(fillDocument('{{customer.name}}', { 'customer.name': "$& $1 $$ $' $`" })).toBe("$& $1 $$ $' $`")
  })
  it('HTML and script tags pass through untouched (plain-text renderer)', () => {
    const evil = '<script>alert(1)</script><b>x</b>'
    expect(fillDocument('{{customer.name}}', { 'customer.name': evil })).toBe(evil)
  })
  it('Kannada and Hindi values are preserved exactly', () => {
    const kn = 'ಆಶಾ ರಾವ್', hi = 'आशा राव'
    expect(fillDocument('{{customer.name}} / {{unit.no}}', { 'customer.name': kn, 'unit.no': hi })).toBe(`${kn} / ${hi}`)
  })
  it('empty body and body with no placeholders', () => {
    expect(fillDocument('', v)).toBe('')
    expect(renderDocument('receipt', '', fullCtx())).toEqual({ text: '', paragraphs: [] })
    expect(fillDocument('plain', {})).toBe('plain')
  })
  it('paragraphs come from paragraphsOf (blank line splits, single newline joins)', () => {
    const r = renderDocument('receipt', 'Dear {{customer.name}},\nthanks.\n\n\nAmount {{amount}}\r\n\r\nBye', fullCtx())
    expect(r.paragraphs).toEqual(['Dear Asha, thanks.', 'Amount Rs. 1.00', 'Bye'])
  })
})

describe('P4-12 money via pdfRupees', () => {
  const amt = (p: number | undefined) => buildValues('receipt', fullCtx({ receipt: { amountPaise: p } })).amount
  it('0 paise', () => { expect(amt(0)).toBe('Rs. 0.00') })
  it('1 paisa', () => { expect(amt(1)).toBe('Rs. 0.01') })
  it('Rs 50 crore with Indian grouping', () => { expect(amt(50_00_00_000_00)).toBe('Rs. 50,00,00,000.00') })
  it('negative amount keeps its sign', () => { expect(amt(-50000)).toBe('Rs. -500.00') })
  it('missing / NaN / Infinity give "" so the token stays visible', () => {
    expect(amt(undefined)).toBe('')
    expect(amt(NaN)).toBe('')
    expect(amt(Infinity)).toBe('')
    expect(renderDocument('receipt', 'Paid {{amount}}', fullCtx({ receipt: {} })).text).toBe('Paid {{amount}}')
  })
  it('booking value 0 is shown, not dropped as falsy', () => {
    expect(buildValues('allotment', fullCtx({ booking: { agreedValuePaise: 0 } }))['booking.value']).toBe('Rs. 0.00')
  })
  // BUG documentLib.ts:46 - money() accepts any finite number, so fractional paise (1.5) render as "Rs. 0.1.5".
  // Fix: `Number.isSafeInteger(p) ? pdfRupees(p) : ''` (or round to the nearest paisa first).
  it('fractional paise do not produce a malformed amount', () => {
    expect(amt(1.5)).toMatch(/^(Rs\. \d[\d,]*\.\d{2})?$/)
  })
})

describe('P4-12 dates in IST', () => {
  it('UTC 18:30 and later is the next IST day', () => {
    expect(formatDateIst('2026-12-31T18:29:59.999Z')).toBe('31 Dec 2026')
    expect(formatDateIst('2026-12-31T18:30:00.000Z')).toBe('1 Jan 2027')
  })
  it('date-only strings are not shifted', () => {
    expect(formatDateIst('2027-01-05')).toBe('5 Jan 2027')
  })
  it('empty, null, invalid and {seconds} give ""', () => {
    for (const x of ['', null, undefined, 'junk', new Date('x'), { seconds: 1 } as any]) expect(formatDateIst(x)).toBe('')
  })
  it('date placeholder uses ctx.now in IST', () => {
    expect(buildValues('demand', fullCtx({ now: new Date('2026-12-20T18:30:00.000Z') })).date).toBe('21 Dec 2026')
  })
  // BUG documentLib.ts:23-24 - a YYYY-MM-DD string is not validated, so '2026-13-01' prints "1 undefined 2026".
  // Fix: validate 1<=m<=12 and the day against the month (Date.UTC round-trip), else return ''.
  it('impossible date-only string gives "" not "1 undefined 2026"', () => {
    expect(formatDateIst('2026-13-01')).toBe('')
  })
})

describe('P4-12 applicants', () => {
  const vals = (applicants?: { name?: string }[]) => buildValues('booking-confirmation', fullCtx({ customer: applicants ? { applicants } : {} }))
  it('single applicant, no co-applicant', () => {
    expect(vals([{ name: 'Asha' }])).toMatchObject({ 'customer.name': 'Asha', applicants: 'Asha' })
  })
  it('primary + 3 co-applicants joined with commas and "and"', () => {
    expect(vals([{ name: 'Asha' }, { name: 'Ravi' }, { name: 'Meena' }, { name: 'Kiran' }])).toMatchObject({
      'customer.name': 'Asha', applicants: 'Asha, Ravi, Meena and Kiran',
    })
  })
  it('two applicants', () => {
    expect(vals([{ name: 'Asha' }, { name: 'Ravi' }]).applicants).toBe('Asha and Ravi')
  })
  it('blank / whitespace / missing names are skipped and trimmed', () => {
    expect(vals([{ name: '  ' }, { name: ' Asha ' }, {}, { name: 'Ravi' }])).toMatchObject({ 'customer.name': 'Asha', applicants: 'Asha and Ravi' })
  })
  it('no applicants at all: both tokens stay visible', () => {
    expect(vals(undefined)).toMatchObject({ 'customer.name': '', applicants: '' })
    expect(renderDocument('allotment', '{{customer.name}} / {{applicants}}', fullCtx({ customer: {} })).text).toBe('{{customer.name}} / {{applicants}}')
  })
  it('empty context does not throw', () => {
    for (const k of DOCUMENT_KINDS) expect(() => renderDocument(k, tokens(k), {})).not.toThrow()
  })
})
