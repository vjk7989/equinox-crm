import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import type { Deal, Lead, Payment } from '../data'
import { csvCell, csvFilename, dealColumns, leadColumns, paymentColumns, toCsv } from './csvExport'
import { DEFAULT_STATUSES } from './leadStatuses'

const labels = { lists: DEFAULT_LISTS, statuses: DEFAULT_STATUSES }

describe('csvCell', () => {
  it('quotes commas, quotes and newlines per RFC4180', () => {
    expect(csvCell('a,b')).toBe('"a,b"')
    expect(csvCell('say "hi"')).toBe('"say ""hi"""')
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"')
    expect(csvCell('plain')).toBe('plain')
  })

  it.each(['=1+1', '+91', '-cmd', '-5+1', '@SUM(A1)', '\tx', '\rx'])('guards formula start %j', value => {
    expect(csvCell(value).replace(/^"|"$/g, '').startsWith("'")).toBe(true)
  })

  it.each([['-5', '-5'], ['-500.00', '-500.00'], [-5, '-5']])('leaves the plain number %j unprefixed', (value, out) => {
    expect(csvCell(value)).toBe(out)
  })

  it('renders null and undefined as empty, never "undefined"', () => {
    expect(csvCell(undefined)).toBe('')
    expect(csvCell(null)).toBe('')
    expect(csvCell(0)).toBe('0')
  })
})

describe('toCsv and rows', () => {
  it('writes a header and CRLF rows', () => {
    expect(toCsv([{ header: 'A', value: (row: { a: string }) => row.a }], [{ a: 'x' }, { a: 'y,z' }])).toBe('A\r\nx\r\n"y,z"\r\n')
  })

  it('labels lead columns from the lists and leaves empty config/budget blank', () => {
    const lead = { id: 'L1', name: 'Asha', phone: '98', email: '', source: DEFAULT_LISTS.sources[0].id, budget: 0, config: '', project: '', status: 'pre-rnr', exec: 'Ravi', city: '', created: '2026-12-01' } as Lead
    const csv = toCsv(leadColumns(labels), [lead])
    expect(csv).not.toContain('undefined')
    expect(csv).toContain(DEFAULT_LISTS.sources[0].label)
    expect(csv).toContain('RNR')
    expect(csv.split('\r\n')[1]).toContain(',,')
  })

  it('labels deal stage and payment milestone', () => {
    const deal = { id: 'D1', unit: 'A-101', unitId: 'u', customer: 'Asha', value: 5000000, exec: 'Ravi', stage: DEFAULT_LISTS.dealStages[0].id, project: '', created: '' } as Deal
    expect(toCsv(dealColumns(labels), [deal])).toContain(DEFAULT_LISTS.dealStages[0].label)
    const payment = { id: 'P1', booking: 'B1', customer: 'Asha', milestone: DEFAULT_LISTS.milestones[0].id, due: '', amount: 100, paid: 0, status: 'Due', mode: '' } as Payment
    const csv = toCsv(paymentColumns(labels), [payment])
    expect(csv).toContain(DEFAULT_LISTS.milestones[0].label)
    expect(csv).not.toContain('undefined')
  })
})

describe('csvFilename', () => {
  it('includes the kind and the date', () => {
    expect(csvFilename('leads', new Date('2026-12-18T10:00:00Z'))).toBe('leads-2026-12-18.csv')
  })
})

describe('lead budget columns (#47)', () => {
  const column = (header: string) => leadColumns(labels).find(item => item.header === header)!
  const lead = (extra: Record<string, unknown>) => ({ id: 'L1', ...extra }) as unknown as Lead

  it('exports the budget range label and leaves numeric Budget empty unless above zero', () => {
    expect(column('Budget range').value(lead({ budgetRange: '₹1–1.5Cr' }))).toBe('₹1–1.5Cr')
    expect(column('Budget range').value(lead({}))).toBe('')
    expect(column('Budget').value(lead({ budget: 0 }))).toBe('')
    expect(column('Budget').value(lead({ budget: 4500000 }))).toBe(4500000)
  })
})

describe('custom field columns (OA1.9)', async () => {
  const { leadColumns, toCsv } = await import('./csvExport')
  const { freshDefaultLists } = await import('../../functions/src/crm/listsLib')
  const fields = [
    { id: 'note', entity: 'leads', label: 'Note', type: 'text', required: false, order: 1, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true },
    { id: 'secret', entity: 'leads', label: 'Secret', type: 'text', required: false, order: 2, section: '', viewRoles: ['manager'], editRoles: [], showInList: false, filterable: false, active: true },
  ] as never[]
  const lead = { id: 'L1', name: 'A', custom: { note: 'hello', secret: 'hidden' }, firstSource: 'google', landingPage: '/lp' } as never

  it('adds visible custom fields and original-source columns, never fields hidden from the role', () => {
    const csv = toCsv(leadColumns({ lists: freshDefaultLists(), statuses: [], fields, role: 'executive' }), [lead])
    expect(csv.split('\r\n')[0]).toContain('Note')
    expect(csv.split('\r\n')[0]).not.toContain('Secret')
    expect(csv).toContain('hello')
    expect(csv).not.toContain('hidden')
    expect(csv).toContain('google')
  })
})
