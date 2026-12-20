import { describe, expect, it } from 'vitest'
import { freshDefaultLists } from '../../functions/src/crm/listsLib'
import { visibleDefs, type FieldDef } from '../../functions/src/crm/customFieldsLib'
import { customDisplay, customFilterDefs, customListColumns, matchesCustomFilters, withCustomColumns } from './columns'
import { csvCell, dealColumns, leadColumns, toCsv } from './csvExport'
import { customValuesOf, filePath, groupBySection } from './customFieldInputs'

// OA1 (4/9) edge cases: role/section rendering, hidden fields in lists and CSV, filters, formula injection.
const lists = freshDefaultLists()
const def = (extra: Partial<FieldDef>): FieldDef => ({ id: 'f', entity: 'leads', label: 'F', type: 'text', required: false, order: 10, section: '', viewRoles: [], editRoles: [], showInList: true, filterable: true, active: true, ...extra })
const header = (csv: string) => csv.split('\r\n')[0]

describe('CSV formula injection in custom values', () => {
  it.each(['=1+1', '+SUM(A1)', '-2+3', '@cmd', '\t=1', '\r=1', '=HYPERLINK("http://evil","x")'])('%j is neutralised', value => {
    expect(csvCell(value).replace(/^"/, '')).toMatch(/^'/)
  })
  it('a text custom field starting with = is escaped in the lead export', () => {
    const csv = toCsv(leadColumns({ lists, statuses: [], fields: [def({ id: 'note', label: 'Note' })], role: 'executive' }), [{ id: 'L1', custom: { note: '=cmd|"/c calc"!A1' } } as never])
    const cells = csv.split('\r\n')[1]
    expect(cells).toContain(`"'=cmd|""/c calc""!A1"`)
  })
  it('a select label starting with @ or a multiselect whose first label starts with + is escaped', () => {
    const custom = { ...lists, custom: { evil: { id: 'evil', label: 'Evil', items: [{ id: 'a', label: '@SUM(1)', active: true }, { id: 'b', label: '+x', active: true }] } } } as never
    const fields = [def({ id: 's', label: 'S', type: 'select', listId: 'evil' }), def({ id: 'm', label: 'M', type: 'multiselect', listId: 'evil', order: 11 })]
    const row = toCsv(leadColumns({ lists: custom, statuses: [], fields, role: 'admin' }), [{ id: 'L1', custom: { s: 'a', m: ['b', 'a'] } } as never]).split('\r\n')[1]
    expect(row).toContain(",'@SUM(1),")
    expect(row).toContain("'+x; @SUM(1)")
  })
  it('a negative number custom value is exported as a plain number (no formula risk)', () => {
    expect(csvCell(customDisplay(def({ type: 'number' }), -5, lists))).toBe('-5')
  })
})

describe('hidden fields never shown or exported', () => {
  const fields = [
    def({ id: 'open', label: 'OpenField' }),
    def({ id: 'mgr', label: 'MgrOnly', viewRoles: ['manager'] }),
    def({ id: 'off', label: 'Inactive', active: false }),
    def({ id: 'deal', label: 'DealField', entity: 'deals' }),
  ]
  const lead = { id: 'L1', custom: { open: 'o', mgr: 'SECRET-M', off: 'SECRET-OFF', deal: 'SECRET-D' } } as never
  it('executive: only the open field in header and body', () => {
    const csv = toCsv(leadColumns({ lists, statuses: [], fields, role: 'executive' }), [lead])
    expect(header(csv)).toContain('OpenField')
    for (const secret of ['MgrOnly', 'Inactive', 'DealField', 'SECRET']) expect(csv).not.toContain(secret)
  })
  it('admin sees role-limited fields but never inactive or other-entity ones', () => {
    const csv = toCsv(leadColumns({ lists, statuses: [], fields, role: 'admin' }), [lead])
    expect(csv).toContain('SECRET-M')
    expect(csv).not.toContain('SECRET-OFF')
    expect(csv).not.toContain('SECRET-D')
  })
  it('no role given: role-limited fields stay out', () => {
    expect(toCsv(leadColumns({ lists, statuses: [], fields }), [lead])).not.toContain('SECRET-M')
  })
  it('deal export only carries deal fields', () => {
    const csv = toCsv(dealColumns({ lists, statuses: [], fields, role: 'admin' }), [{ id: 'D1', custom: { deal: 'dv', open: 'LEADVAL' } } as never])
    expect(csv).toContain('dv')
    expect(csv).not.toContain('LEADVAL')
  })
  it('list columns: showInList false, hidden and inactive fields are not columns', () => {
    const cols = customListColumns([...fields, def({ id: 'nolist', showInList: false })], 'leads', 'executive', lists)
    expect(cols.map(column => column.key)).toEqual(['cf_open'])
  })
  it('custom stored as list, string or null renders blank cells', () => {
    const cols = customListColumns(fields, 'leads', 'executive', lists)
    for (const custom of [['o'], 'o', null, 5]) expect(withCustomColumns([{ id: 'x', custom }], cols)[0].cf_open).toBe('')
    for (const custom of [['o'], 'o', null]) expect(customValuesOf({ custom })).toEqual({})
  })
})

describe('sections by role', () => {
  it('unsectioned fields first, then sections in admin order, empty sections dropped for the role', () => {
    const defs = [
      def({ id: 'a', section: 'Finance', order: 1 }),
      def({ id: 'b', section: '', order: 2 }),
      def({ id: 'c', section: 'Legal', order: 3, viewRoles: ['manager'] }),
      def({ id: 'd', section: 'Finance', order: 4 }),
    ]
    const groups = (role: string) => groupBySection(visibleDefs(defs, 'leads', role))
    expect(groups('executive').map(group => [group.section, group.defs.map(item => item.id)])).toEqual([['', ['b']], ['Finance', ['a', 'd']]])
    expect(groups('manager').map(group => group.section)).toEqual(['', 'Finance', 'Legal'])
  })
  it('an empty list gives no groups', () => {
    expect(groupBySection([])).toEqual([])
  })
})

describe('filters', () => {
  const defs = customFilterDefs([def({ id: 'd', type: 'date' }), def({ id: 's', type: 'select', listId: 'sources' }), def({ id: 'n', type: 'number' }), def({ id: 'h', type: 'date', viewRoles: ['manager'] }), def({ id: 'nf', type: 'date', filterable: false })], 'leads', 'executive')
  const row = (d: unknown) => ({ custom: { d } })
  it('only visible filterable select/date fields are offered', () => {
    expect(defs.map(item => item.id).sort()).toEqual(['d', 's'])
  })
  it('from and to are inclusive (IST calendar dates), neighbours excluded', () => {
    const range = { 'd:from': '2026-03-31', 'd:to': '2026-04-01' }
    expect(matchesCustomFilters(row('2026-03-31'), defs, range)).toBe(true)
    expect(matchesCustomFilters(row('2026-04-01'), defs, range)).toBe(true)
    expect(matchesCustomFilters(row('2026-03-30'), defs, range)).toBe(false)
    expect(matchesCustomFilters(row('2026-04-02'), defs, range)).toBe(false)
  })
  it('year boundary and single-sided ranges', () => {
    expect(matchesCustomFilters(row('2026-12-31'), defs, { 'd:to': '2026-12-31' })).toBe(true)
    expect(matchesCustomFilters(row('2027-01-01'), defs, { 'd:to': '2026-12-31' })).toBe(false)
    expect(matchesCustomFilters(row('2027-01-01'), defs, { 'd:from': '2027-01-01' })).toBe(true)
  })
  it('from after to matches nothing; empty filter strings are ignored', () => {
    expect(matchesCustomFilters(row('2026-05-05'), defs, { 'd:from': '2026-06-01', 'd:to': '2026-05-01' })).toBe(false)
    expect(matchesCustomFilters(row(''), defs, { 'd:from': '', 'd:to': '', s: '' })).toBe(true)
  })
  it('missing, numeric or malformed date values never match an active range', () => {
    for (const value of [undefined, null, 20260505, ['2026-05-05']]) expect(matchesCustomFilters(row(value), defs, { 'd:from': '2026-01-01' })).toBe(false)
  })
  it('select filter is exact; a hidden field\'s filter key is ignored for the role', () => {
    expect(matchesCustomFilters({ custom: { s: 'x' } }, defs, { s: 'X' })).toBe(false)
    expect(matchesCustomFilters({ custom: { s: 'x' } }, defs, { s: 'x', 'h:from': '2099-01-01' })).toBe(true)
  })
})

describe('file path depth', () => {
  it.each(['a/b.pdf', '../../etc/passwd', 'x\\y.pdf', 'name with spaces.pdf', ''])('%j stays exactly 5 segments under custom/', name => {
    const path = filePath('leads', 'L1', 'f1', name)
    expect(path.split('/')).toHaveLength(5)
    expect(path.startsWith('custom/leads/L1/f1/')).toBe(true)
  })
})
