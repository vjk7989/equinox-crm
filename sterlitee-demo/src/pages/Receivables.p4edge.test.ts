import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Phase 4 U8 edge cases. No DOM renderer: see panelsC.p4edge.test.ts for the useState harness
// ('direct' calls the component as a function so handlers can run; 'seed' feeds that state to a real render).
const hk = vi.hoisted(() => ({ mode: 'real' as 'real' | 'direct' | 'seed', table: [] as unknown[], index: 0, queue: [] as unknown[] }))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  const useState = (initial: unknown) => {
    if (hk.mode === 'direct') {
      const slot = hk.index++
      if (!(slot in hk.table)) hk.table[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      return [hk.table[slot], (next: unknown) => { hk.table[slot] = typeof next === 'function' ? (next as (value: unknown) => unknown)(hk.table[slot]) : next }]
    }
    if (hk.mode === 'seed' && hk.queue.length) return actual.useState(hk.queue.shift())
    return actual.useState(initial as never)
  }
  return { ...actual, default: { ...actual, useState }, useState }
})
vi.mock('firebase/firestore', async importOriginal => ({ ...(await importOriginal<object>()), where: (field: string, op: string, value: unknown) => ({ field, op, value }) }))
vi.mock('firebase/functions', () => ({ getFunctions: () => ({}), httpsCallable: () => async () => ({ data: {} }) }))
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))
const live = vi.hoisted(() => ({
  calls: [] as { name: string; key: string; constraints: () => unknown[]; enabled?: boolean }[],
  rows: {} as Record<string, { id: string }[]>,
}))
vi.mock('../crm/receivablesClient', async importOriginal => {
  const actual = await importOriginal<typeof import('../crm/receivablesClient')>()
  return {
    ...actual,
    useSettings: () => actual.settingsOf(undefined),
    useCollection: (name: string, key: string, constraints: () => unknown[], enabled?: boolean) => {
      live.calls.push({ name, key, constraints, enabled })
      return { rows: live.rows[name] ?? [], loading: false, failed: false, retry: () => undefined }
    },
  }
})
const crm = vi.hoisted(() => ({ role: { id: 'executive' }, user: { email: 'Ravi@Sterlitee.com' } }))
vi.mock('../crm/context', () => ({ useCrm: () => crm }))

const { ReceivablesView, Receivables } = await import('./Receivables')
const { settingsOf, receiptsCsv, ageingOf, forecastRows, atsVsAtb, ownerFilter } = await import('../crm/receivablesClient')
const { forecastByWeek, forecastByMonth, overdueByOwner } = await import('../../functions/src/crm/collectionForecastLib')
const { Button } = await import('../ui/Button')
const { DataList } = await import('../ui/DataList')

type El = { type: unknown; props: Record<string, any> }
const isEl = (node: unknown): node is El => !!node && typeof node === 'object' && 'props' in (node as object)
const walk = (node: unknown, out: El[] = []): El[] => {
  if (Array.isArray(node)) node.forEach(child => walk(child, out))
  else if (isEl(node)) {
    out.push(node)
    for (const value of Object.values(node.props)) if (Array.isArray(value) || isEl(value)) walk(value, out)
  }
  return out
}
const direct = <TProps,>(component: (props: TProps) => unknown, props: TProps) => {
  hk.mode = 'direct'
  hk.index = 0
  try { return component(props) } finally { hk.mode = 'real' }
}

const settings = settingsOf(undefined)
type Tab = 'receipts' | 'ageing' | 'forecast' | 'atsatb' | 'milestones'
const props = (patch: Record<string, unknown> = {}) => ({ settings, role: 'admin', payments: [], receipts: [], certs: [], today: '2026-12-20', initialTab: 'receipts' as Tab, onCertify: async () => null, ...patch }) as never
const view = (patch: Record<string, unknown> = {}) => renderToStaticMarkup(h(ReceivablesView, props(patch)))

beforeEach(() => {
  hk.table = []
  live.calls = []
  live.rows = {}
  crm.role = { id: 'executive' }
  crm.user = { email: 'Ravi@Sterlitee.com' }
})

// ---------------- Receipts register + CSV ----------------
describe('U8 receipts CSV', () => {
  const HEADER = 'Number,Series,Date,Booking,Amount (INR),Mode,Reference,Status'
  const lines = (csv: string) => csv.split('\r\n')

  it('header order is fixed and the file ends with CRLF', () => {
    const csv = receiptsCsv([])
    expect(csv).toBe(`${HEADER}\r\n`)
  })

  it('amounts are raw rupees with 2 decimals, not Indian-formatted', () => {
    const csv = receiptsCsv([{ id: 'r', number: 'R-1', receivedOn: '2026-01-02', bookingId: 'B-1', amountPaise: 123456789, mode: 'NEFT', reference: 'utr', status: 'active' }])
    expect(lines(csv)[1]).toBe('R-1,Receipt,2026-01-02,B-1,1234567.89,NEFT,utr,active')
    expect(csv).not.toContain('12,34,567')
    expect(csv).not.toContain('₹')
  })

  it('quotes commas, quotes and newlines', () => {
    const csv = receiptsCsv([{ id: 'r', number: 'R-1', amountPaise: 100, mode: 'Cheque', reference: 'HDFC, "Main" br\nline2', status: 'active' }])
    expect(csv).toContain('"HDFC, ""Main"" br\nline2"')
  })

  it.each(['=HYPERLINK("http://x")', '+91 98', '-2+3', '@SUM(A1)', '\t=1'])('neutralises formula injection for %j', reference => {
    const csv = receiptsCsv([{ id: 'r', number: 'R', amountPaise: 100, reference, status: 'active' }])
    const cell = lines(csv)[1].split(',').slice(6).join(',')
    expect(cell.replace(/^"/, '').startsWith("'")).toBe(true)
  })

  it('opening and reversal rows are labelled; missing fields become empty cells', () => {
    const csv = receiptsCsv([
      { id: 'o', number: 'OPEN-1', opening: true, amountPaise: 500, status: 'active' },
      { id: 'x', number: 'R-1-R', reversalOf: 'r', status: 'cancelled' },
      { id: 'm' },
    ])
    expect(lines(csv)[1]).toBe('OPEN-1,Opening balance,,,5.00,,,active')
    expect(lines(csv)[2]).toBe('R-1-R,Receipt,,,0.00,,,Reversal')
    expect(lines(csv)[3]).toBe(',Receipt,,,0.00,,,')
  })

  // Fixed bug, kept as a regression: src/crm/csvExport.ts:17 (via receivablesClient.ts:126) - reversal receipts carry negative amountPaise
  // (functions/src/crmApprovals.ts:97), so Amount becomes "-500.00", matches FORMULA_START and is written as
  // "'-500.00": a text cell that breaks SUM in the register. Fix: in csvCell skip the prefix when the text is a
  // plain number (/^-?\d+(\.\d+)?$/), or have the Amount column return a number and skip numbers.
  it('a reversal amount stays a number in the CSV', () => {
    const csv = receiptsCsv([{ id: 'x', number: 'R-1-R', reversalOf: 'r', amountPaise: -50000, status: 'cancelled' }])
    expect(lines(csv)[1]).toBe('R-1-R,Receipt,,,-500.00,,,Reversal')
  })

  it('register sorts newest first, disables export when empty, and escapes HTML', () => {
    expect(view()).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?Export CSV/)
    const out = view({ receipts: [
      { id: 'a', number: 'A', receivedOn: '2026-01-01', amountPaise: 100, status: 'active' },
      { id: 'b', number: 'B', receivedOn: '2026-03-01', amountPaise: 100, status: 'active', bookingId: '<script>x</script>', reference: '<b>r</b>' },
    ] })
    expect(out.indexOf('>B<')).toBeLessThan(out.indexOf('>A<'))
    expect(out).not.toContain('<script>x')
    expect(out).toContain('&lt;script&gt;')
    expect(out).not.toContain('<b>r</b>')
  })

  it('register amounts use inr(paise / 100)', () => {
    expect(view({ receipts: [{ id: 'a', number: 'A', receivedOn: '2026-01-01', amountPaise: 1234567800, status: 'active' }] })).toContain('₹1,23,45,678')
  })
})

// ---------------- Ageing ----------------
describe('U8 ageing', () => {
  const today = '2026-12-20'
  const dueDaysAgo = (days: number) => new Date(Date.UTC(2026, 11, 20 - days)).toISOString().slice(0, 10)
  const row = (days: number, extra: object = {}) => ({ id: `d${days}`, amount: 1, paid: 0, due: dueDaysAgo(days), ...extra })
  const bucketOf = (days: number, bounds?: number[]) => {
    const buckets = ageingOf([row(days)] as never, bounds ? { ...settings.bookings, ageingBuckets: bounds } : settings.bookings, today)
    return buckets.find(bucket => bucket.total > 0)?.label ?? 'none'
  }

  it.each([[0, 'none'], [1, '0-30'], [30, '0-30'], [31, '31-60'], [60, '31-60'], [61, '61-90'], [90, '61-90'], [91, '90+'], [-5, 'none']])('%i days overdue -> %s', (days, label) => {
    expect(bucketOf(days)).toBe(label)
  })

  it('admin-defined buckets drive the labels and boundaries', () => {
    expect(ageingOf([], { ...settings.bookings, ageingBuckets: [15, 45] }, today).map(bucket => bucket.label)).toEqual(['0-15', '16-45', '45+'])
    expect(bucketOf(15, [15, 45])).toBe('0-15')
    expect(bucketOf(16, [15, 45])).toBe('16-45')
    expect(bucketOf(46, [15, 45])).toBe('45+')
  })

  it('an empty data set shows "Nothing is overdue." instead of ₹0 rows', () => {
    const buckets = ageingOf([], settings.bookings, today)
    expect(buckets.every(bucket => bucket.total === 0)).toBe(true)
    const out = view({ initialTab: 'ageing' })
    expect(out).toContain('Nothing is overdue.')
    expect(out).not.toContain('0-30')
  })

  it('the top bucket reads "Over N days", N being the last admin bucket', () => {
    expect(view({ initialTab: 'ageing', payments: [row(91)] })).toContain('Over 90 days')
    const custom = { ...settings, bookings: { ...settings.bookings, ageingBuckets: [15, 45] } }
    const out = view({ initialTab: 'ageing', settings: custom, payments: [row(46), row(16)] })
    expect(out).toContain('Over 45 days')
    expect(out).toContain('16-45')
    expect(out).not.toContain('45+')
  })

  it('archived, paid, undated rows are skipped; ATB is split out', () => {
    const buckets = ageingOf([row(10, { archived: true }), row(11, { paid: 1 }), { id: 'u', amount: 5, paid: 0 }, row(12, { track: 'atb', amount: 2 }), row(13, { amount: 3 })] as never, settings.bookings, today)
    expect(buckets[0]).toMatchObject({ ats: 300, atb: 200, total: 500 })
    expect(buckets.slice(1).every(bucket => bucket.total === 0)).toBe(true)
  })
})

// ---------------- Forecast ----------------
describe('U8 forecast', () => {
  const payment = (id: string, due: string, extra: object = {}) => ({ id, amount: 100, paid: 0, due, execEmail: 'a@x.com', ...extra })

  it('weeks start on Monday: Sunday 20 Dec falls in the week from 14 Dec, Monday 21 Dec opens a new week', () => {
    const rows = forecastRows([payment('sun', '2026-12-20'), payment('mon', '2026-12-21')] as never, [])
    expect(forecastByWeek(rows, '2026-12-20').map(bucket => [bucket.key, bucket.totalPaise])).toEqual([['2026-12-14', 10000], ['2026-12-21', 10000]])
  })

  it('month buckets split on 31 Dec / 1 Jan', () => {
    const rows = forecastRows([payment('a', '2026-12-31'), payment('b', '2027-01-01')] as never, [])
    expect(forecastByMonth(rows, '2026-12-20').map(bucket => bucket.key)).toEqual(['2026-12', '2027-01'])
  })

  it('due today is forecast, due yesterday is overdue (never both)', () => {
    const rows = forecastRows([payment('today', '2026-12-20'), payment('yday', '2026-12-19')] as never, [])
    expect(forecastByWeek(rows, '2026-12-20').reduce((sum, bucket) => sum + bucket.totalPaise, 0)).toBe(10000)
    expect(overdueByOwner(rows, '2026-12-20')).toEqual([{ owner: 'a@x.com', count: 1, paise: 10000 }])
  })

  it('overdue with no owner is grouped as "unassigned" and shown', () => {
    const rows = forecastRows([payment('a', '2026-01-01', { execEmail: undefined }), payment('b', '2026-01-02', { execEmail: '' }), payment('c', '2026-01-03')] as never, [])
    expect(overdueByOwner(rows, '2026-12-20')).toEqual([{ owner: 'unassigned', count: 2, paise: 20000 }, { owner: 'a@x.com', count: 1, paise: 10000 }])
    expect(view({ initialTab: 'forecast', payments: [payment('a', '2026-01-01', { execEmail: undefined })] })).toContain('unassigned')
  })

  it('undated rows get "No due date"; uncertified milestones are kept apart from ready ones', () => {
    const payments = [payment('u', ''), { ...payment('m', '2026-12-22'), needsCertification: true, projectId: 'p', rowKey: 'slab' }, payment('r', '2026-12-23')]
    const weekly = forecastByWeek(forecastRows(payments as never, []), '2026-12-20')
    expect(weekly[0]).toMatchObject({ key: '2026-12-21', certifiedPaise: 10000, uncertifiedPaise: 10000 })
    expect(weekly[1].key).toBe('undated')
    expect(forecastByWeek(forecastRows(payments as never, [{ id: 'c', projectId: 'p', rowKey: 'slab' }] as never), '2026-12-20')[0]).toMatchObject({ certifiedPaise: 20000, uncertifiedPaise: 0 })
    expect(view({ initialTab: 'forecast', payments })).toContain('No due date')
  })

  it('switching to month regroups and relabels the column', () => {
    const tree = direct(ReceivablesView, props({ initialTab: 'forecast', payments: [payment('a', '2026-12-22')] }))
    walk(tree).find(item => item.props.label === 'Group by')!.props.onChange('month')
    const after = direct(ReceivablesView, props({ initialTab: 'forecast', payments: [payment('a', '2026-12-22')] }))
    const list = walk(after).find(item => item.type === DataList && item.props.label === 'Collection forecast')!
    expect(list.props.rows.map((bucket: { key: string }) => bucket.key)).toEqual(['2026-12'])
    expect(list.props.columns[0].header).toBe('Month')
  })
})

// ---------------- ATS vs ATB ----------------
describe('U8 ATS vs ATB', () => {
  it('splits billed and received by track, untracked counts as ATS, archived excluded', () => {
    const payments = [{ id: 'a', amount: 1000, paid: 400, track: 'ats' }, { id: 'b', amount: 500, paid: 0 }, { id: 'c', amount: 300, paid: 100, track: 'atb' }, { id: 'd', amount: 9999, paid: 0, track: 'atb', archived: true }]
    expect(atsVsAtb(payments as never)).toEqual({ ats: { billed: 150000, received: 40000 }, atb: { billed: 30000, received: 10000 } })
    const out = view({ initialTab: 'atsatb', payments })
    expect(out).toContain('₹1,500')
    expect(out).toContain('₹1,100')
    // The page is gross: ATB (5% on top by default) owes 200 + 10 GST. The pure atsVsAtb call above has no tax context.
    expect(out).toContain('₹210')
  })
  it('empty gives ₹0 tiles', () => {
    expect(view({ initialTab: 'atsatb' }).match(/₹0/g)?.length).toBeGreaterThanOrEqual(4)
  })
})

// ---------------- Milestones ----------------
describe('U8 milestones and Certify', () => {
  const slab = { id: 'p1', amount: 1000, paid: 0, needsCertification: true, projectId: 'pr', rowKey: 'slab', milestone: 'Slab' }
  const withCertify = (roles: string[]) => ({ ...settings, bookings: { ...settings.bookings, roles: { ...settings.bookings.roles, certify: roles } } })

  it.each([['admin', true], ['accounts', false], ['manager', false], ['executive', false]])('default roles: %s sees Certify = %s', (role, shown) => {
    expect(view({ initialTab: 'milestones', role, payments: [slab] }).includes('>Certify<')).toBe(shown)
  })
  it('admin can grant certify to accounts', () => {
    expect(view({ initialTab: 'milestones', role: 'accounts', settings: withCertify(['accounts']), payments: [slab] })).toContain('>Certify<')
    expect(view({ initialTab: 'milestones', role: 'manager', settings: withCertify(['accounts']), payments: [slab] })).not.toContain('>Certify<')
  })
  it('no onCertify means no Certify button, even for admin', () => {
    expect(view({ initialTab: 'milestones', payments: [slab], onCertify: undefined })).not.toContain('>Certify<')
  })
  it('certified rows show a badge; archived and plain rows are not listed', () => {
    const out = view({ initialTab: 'milestones', payments: [slab, { ...slab, id: 'p2', milestone: 'Gone', archived: true }, { ...slab, id: 'p3', milestone: 'Plain', needsCertification: false }], certs: [{ id: 'c', projectId: 'pr', rowKey: 'slab' }] })
    expect(out).toContain('Certified')
    expect(out).not.toContain('>Certify<')
    expect(out).not.toContain('Gone')
    expect(out).not.toContain('Plain')
  })
  it('a refused certify shows the error; a success shows a notice', async () => {
    const onCertify = vi.fn(async () => 'Not permitted')
    const tree = direct(ReceivablesView, props({ initialTab: 'milestones', payments: [slab], onCertify }))
    const list = walk(tree).find(item => item.type === DataList)!
    const button = list.props.columns.find((column: { key: string }) => column.key === 'state').render(slab)
    expect(button.type).toBe(Button)
    await button.props.onClick()
    expect(onCertify).toHaveBeenCalledWith(slab)
    expect(hk.table[3]).toBe('Not permitted')
    expect(hk.table[4]).toBe('')
    onCertify.mockResolvedValueOnce(null as never)
    await button.props.onClick()
    expect(hk.table[2]).toBe('Slab certified')
  })
  it('escapes HTML in milestone and project names', () => {
    const out = view({ initialTab: 'milestones', payments: [{ ...slab, milestone: '<img src=q>', projectId: '<b>p</b>' }] })
    expect(out).not.toContain('<img src=q>')
    expect(out).not.toContain('<b>p</b>')
  })
})

// ---------------- Executive scope ----------------
describe('U8 executive filtering', () => {
  const run = () => { const tree = Receivables(); return tree }
  const receiptCalls = () => live.calls.filter(call => call.name === 'crm_receipts')
  type Constraint = { field: string; op: string; value: unknown }

  it('ownerFilter: executives filter by their own lower-cased execEmail; other roles are not filtered', () => {
    expect(ownerFilter('executive', '  Ravi@Sterlitee.com ')).toEqual([{ field: 'execEmail', op: '==', value: 'ravi@sterlitee.com' }])
    for (const role of ['admin', 'manager', 'accounts']) expect(ownerFilter(role, 'x@y.z')).toEqual([])
  })

  const OWN = [{ field: 'execEmail', op: '==', value: 'ravi@sterlitee.com' }]

  it('executives query payments and receipts by execEmail == and bookings in the same scope', () => {
    run()
    expect(live.calls.find(item => item.name === 'crm_payments')!.constraints()).toEqual(OWN)
    expect(receiptCalls()).toHaveLength(1)
    expect(receiptCalls()[0].constraints()).toEqual(OWN)
    expect(receiptCalls()[0].enabled).not.toBe(false)
    const bookings = live.calls.find(item => item.name === 'crm_bookings')!
    expect(bookings.constraints()).toEqual(OWN)
    expect(bookings.key).toBe(live.calls.find(item => item.name === 'crm_payments')!.key)
  })

  it('manager and accounts query receipts and payments unfiltered', () => {
    for (const id of ['manager', 'accounts']) {
      live.calls = []
      crm.role = { id }
      run()
      expect(receiptCalls()[0].constraints()).toEqual([])
      expect(live.calls.find(item => item.name === 'crm_payments')!.constraints()).toEqual([])
      expect(live.calls.find(item => item.name === 'crm_bookings')!.constraints()).toEqual([])
    }
  })

  it('an executive with no bookings still gets the filtered receipts query (it just returns nothing)', () => {
    live.rows.crm_bookings = []
    run()
    expect(receiptCalls()[0].constraints()).toEqual(OWN)
    expect(receiptCalls()[0].enabled).not.toBe(false)
  })

  // Fixed bug, kept as a regression: receipts used where('bookingId', 'in', ids.slice(0, 30)), dropping bookings 31+.
  it('an executive with 35 bookings is not capped: no bookingId "in" list at all', () => {
    live.rows.crm_bookings = Array.from({ length: 35 }, (_, index) => ({ id: `B-${index + 1}` }))
    run()
    const constraints = receiptCalls().flatMap(call => call.constraints() as Constraint[])
    expect(constraints.some(item => item.field === 'bookingId')).toBe(false)
    expect(constraints).toEqual(OWN)
  })
})

describe('Design system', () => {
  it('no confirm() and only src/ui components in the U8 sources', async () => {
    const { readFileSync } = await import('node:fs')
    const source = readFileSync(new URL('./Receivables.tsx', import.meta.url), 'utf8')
    expect(source).not.toMatch(/\b(window\.)?confirm\(/)
    expect(source).not.toMatch(/<(table|select|dialog)\b/)
  })
})
