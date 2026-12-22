import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Hook mode: call a component as a function, override its state and capture its effects without a DOM (as in GreCheckinPanel.i0edge.test.ts).
// Function initialisers run like React runs them, because the date defaults are lazy.
type HookState = { calls: number; overrides: Record<number, unknown>; setters: Record<number, ReturnType<typeof vi.fn>>; effects: (() => void | (() => void))[] }
let hooks: HookState | null = null
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hooks) return actual.useState(initial)
      const index = hooks.calls++
      const setter = vi.fn()
      hooks.setters[index] = setter
      return [index in hooks.overrides ? hooks.overrides[index] : typeof initial === 'function' ? (initial as () => unknown)() : initial, setter]
    },
    useEffect: (effect: () => void | (() => void), deps?: unknown[]) => (hooks ? void hooks.effects.push(effect) : actual.useEffect(effect, deps)),
  }
})

const firestore = vi.hoisted(() => ({
  collection: vi.fn((_db: unknown, path: string) => ({ op: 'collection', path })),
  where: vi.fn((field: string, op: string, value: unknown) => ({ op: 'where', field, cmp: op, value })),
  orderBy: vi.fn((field: string, dir: string) => ({ op: 'orderBy', field, dir })),
  limit: vi.fn((count: number) => ({ op: 'limit', count })),
  query: vi.fn((source: unknown, ...constraints: unknown[]) => ({ source, constraints })),
  getDocs: vi.fn(),
}))
vi.mock('firebase/firestore', () => firestore)
vi.mock('firebase/storage', () => ({ ref: vi.fn(), getDownloadURL: vi.fn(() => new Promise(() => undefined)) }))
vi.mock('../../firebase', () => ({ db: {}, storage: {}, functions: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: { watermark: 'Exported by Boss' } }) }))
vi.mock('../../auth/activityLog', () => ({ logAudit: vi.fn() }))

const { GreRegisterSection, registerFilename } = await import('./GreRegisterSection')
const { greSections } = await import('./greSections')
const { SECTIONS } = await import('../CrmSettings')
const { Portrait } = await import('../../gre/GreCheckinPanel')
const { checkinCsv } = await import('../../../functions/src/crm/greCheckinLib')
const { DEFAULT_CRM_SETTINGS } = await import('../../crm/crmSettings')
const { CUSTOM_ID, sanitizeLists } = await import('../../../functions/src/crm/listsLib')
const { ROLES } = await import('../../auth/roles')
const { settingsTabsFor } = await import('../../nav')

type Row = Record<string, unknown> & { entryId: string }
type Settings = typeof DEFAULT_CRM_SETTINGS
type Input = ReactElement<{ type?: string; value?: string; min?: string; max?: string; onChange: (event: unknown) => void }>
type Button = ReactElement<{ disabled?: boolean; onClick: () => void; children: ReactNode }>

// useState order: from, to, rows, partners, error. Effects: check-ins load, partners load.
const FROM = 0, TO = 1, ROWS = 2, PARTNERS = 3, ERROR = 4
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const snapOf = (rows: Row[]) => ({ docs: rows.map(({ entryId, ...data }) => ({ id: entryId, data: () => data })) })
const settingsWithPartners = (labels: string[]): Settings => ({ ...DEFAULT_CRM_SETTINGS, lists: sanitizeLists({ ...DEFAULT_CRM_SETTINGS.lists, channelPartners: labels.map((label, index) => ({ id: `c-cp${String(index).padStart(4, '0')}`, label, active: true })) }) })

function call(state: Partial<Record<number, unknown>> = {}, settings: Settings = DEFAULT_CRM_SETTINGS) {
  hooks = { calls: 0, overrides: state as Record<number, unknown>, setters: {}, effects: [] }
  const save = vi.fn(), notify = vi.fn()
  try {
    const tree = (GreRegisterSection as unknown as (props: unknown) => ReactElement)({ settings, save, notify, roles: [] })
    return { tree, save, notify, setters: hooks.setters, effects: hooks.effects }
  } finally {
    hooks = null
  }
}
const findAll = (node: ReactNode, test: (element: ReactElement) => boolean, out: ReactElement[] = []): ReactElement[] => {
  if (Array.isArray(node)) { node.forEach(child => findAll(child, test, out)); return out }
  if (!isValidElement(node)) return out
  if (test(node)) out.push(node)
  findAll((node.props as { children?: ReactNode }).children, test, out)
  return out
}
const textOf = (node: ReactNode): string => {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children)
  return ''
}
const dates = (tree: ReactElement) => findAll(tree, element => element.type === 'input' && (element.props as { type?: string }).type === 'date') as Input[]
const buttons = (tree: ReactElement, label: string) => (findAll(tree, element => element.type === 'button') as Button[]).filter(button => textOf(button.props.children) === label)
// Portraits fetch their own URL; render them as their fallback so static markup works.
const html = (tree: ReactElement) => renderToStaticMarkup(tree)
const lastQuery = () => firestore.query.mock.calls.slice(-1)[0] as [{ path: string }, ...{ op: string; field?: string; cmp?: string; value?: unknown; dir?: string; count?: number }[]]

beforeEach(() => {
  firestore.getDocs.mockReset()
  firestore.query.mockClear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('I1.1 edge, register: date range defaults to today in IST', () => {
  it('just after midnight IST (still the previous day in UTC) the default is the IST date', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-19T18:30:00Z'))
    const [from, to] = dates(call().tree)
    expect(from.props.value).toBe('2026-12-20')
    expect(to.props.value).toBe('2026-12-20')
  })
  it('one second before midnight IST it is still the same IST day', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-19T18:29:59Z'))
    const [from, to] = dates(call().tree)
    expect(from.props.value).toBe('2026-12-19')
    expect(to.props.value).toBe('2026-12-19')
  })
  it('the query reads gre_checkins for date >= from and <= to, newest date first, capped at 500', async () => {
    firestore.getDocs.mockResolvedValue(snapOf([]))
    const { effects } = call({ [FROM]: '2026-12-01', [TO]: '2026-12-19' })
    effects[0]()
    await flush()
    const [source, ...constraints] = lastQuery()
    expect(source.path).toBe('gre_checkins')
    expect(constraints).toEqual([
      { op: 'where', field: 'date', cmp: '>=', value: '2026-12-01' },
      { op: 'where', field: 'date', cmp: '<=', value: '2026-12-19' },
      { op: 'orderBy', field: 'date', dir: 'desc' },
      { op: 'limit', count: 500 },
    ])
  })
  it('each date input bounds the other (From max = To, To min = From)', () => {
    const [from, to] = dates(call({ [FROM]: '2026-12-01', [TO]: '2026-12-19' }).tree)
    expect(from.props.max).toBe('2026-12-19')
    expect(to.props.min).toBe('2026-12-01')
  })
  it('clearing a date (empty value) keeps the previous date instead of querying with an empty bound', () => {
    const { tree, setters } = call({ [FROM]: '2026-12-01', [TO]: '2026-12-19' })
    const [from, to] = dates(tree)
    from.props.onChange({ target: { value: '' } })
    to.props.onChange({ target: { value: '' } })
    expect(setters[FROM]).not.toHaveBeenCalled()
    expect(setters[TO]).not.toHaveBeenCalled()
    from.props.onChange({ target: { value: '2026-12-05' } })
    expect(setters[FROM]).toHaveBeenCalledWith('2026-12-05')
  })
  it('a reversed range (typed past the min/max) does not crash and shows the empty state', async () => {
    firestore.getDocs.mockResolvedValue(snapOf([]))
    const { effects, setters } = call({ [FROM]: '2026-12-20', [TO]: '2026-12-19' })
    effects[0]()
    await flush()
    expect(setters[ROWS]).toHaveBeenCalledWith([])
    const tree = call({ [FROM]: '2026-12-20', [TO]: '2026-12-19' }).tree
    expect(html(tree)).toContain('No check-ins in this period.')
    expect(buttons(tree, 'Download CSV')[0].props.disabled).toBe(true)
  })
})

describe('I1.1 edge, register: table, cap and portraits', () => {
  const row = (index: number, extra: Partial<Row> = {}): Row => ({ entryId: `SRP-D-261219-10${String(index).padStart(4, '0')}`, date: '2026-12-19', time: '10:00', category: 'direct', name: `Visitor ${index}`, mobile: '9876543210', host: { name: 'Asha' }, leadOutcome: 'created', ...extra })
  it('499 rows show no cap note; 500 rows show "Showing the latest 500"', () => {
    expect(html(call({ [ROWS]: Array.from({ length: 499 }, (_, index) => row(index)) }).tree)).not.toContain('Showing the latest')
    expect(html(call({ [ROWS]: Array.from({ length: 500 }, (_, index) => row(index)) }).tree)).toContain('Showing the latest 500')
  })
  it('loaded rows are sorted newest createdAt first; rows without createdAt go last', async () => {
    firestore.getDocs.mockResolvedValue(snapOf([row(1, { createdAt: '2026-12-19T04:00:00Z' }), row(2), row(3, { createdAt: '2026-12-19T06:00:00Z' })]))
    const { effects, setters } = call()
    effects[0]()
    await flush()
    expect((setters[ROWS].mock.calls[0][0] as Row[]).map(item => item.name)).toEqual(['Visitor 3', 'Visitor 1', 'Visitor 2'])
  })
  it('every row has a portrait thumbnail fed with that row', () => {
    const rows = [row(1, { photo: { status: 'taken' } }), row(2, { photo: { status: 'declined' } })]
    const portraits = findAll(call({ [ROWS]: rows }).tree, element => element.type === Portrait) as ReactElement<{ row: Row }>[]
    expect(portraits.map(item => item.props.row.entryId)).toEqual(rows.map(item => item.entryId))
  })
  it('categories show their names; an unknown or prototype-named category shows as stored', () => {
    const out = textOf(call({ [ROWS]: [row(1, { category: 'cpCustomer' }), row(2, { category: 'cp' }), row(3, { category: 'toString' }), row(4, { category: '__proto__' })] }).tree)
    expect(out).toContain('CP Customer')
    expect(out).toContain('Channel Partner')
    expect(out).toContain('toString')
    expect(out).toContain('__proto__')
  })
  it('a row with no host, outcome or photo renders blanks, not a crash', () => {
    expect(() => html(call({ [ROWS]: [{ entryId: 'SRP-D-261219-100000' }] }).tree)).not.toThrow()
  })
  it('markup in a visitor name is escaped', () => {
    expect(html(call({ [ROWS]: [row(1, { name: '<img src=x onerror=alert(1)>' })] }).tree)).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
})

describe('I1.1 edge, register: denied or failed reads show an empty state', () => {
  it('a denied check-in read stores no rows and an error, and the section still renders', async () => {
    firestore.getDocs.mockRejectedValue(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }))
    const { effects, setters } = call()
    effects[0]()
    await flush()
    expect(setters[ROWS]).toHaveBeenCalledWith([])
    expect(setters[ERROR]).toHaveBeenCalledWith('Could not load check-ins')
    const tree = call({ [ERROR]: 'Could not load check-ins' }).tree
    expect(html(tree)).toContain('Could not load check-ins')
    expect(buttons(tree, 'Download CSV')[0].props.disabled).toBe(true)
  })
  it('a denied partners read leaves the list empty and shows "No partners yet."', async () => {
    firestore.getDocs.mockRejectedValue(Object.assign(new Error('denied'), { code: 'permission-denied' }))
    const { effects, setters } = call()
    effects[1]()
    await flush()
    expect(setters[PARTNERS]).not.toHaveBeenCalled()
    expect(html(call().tree)).toContain('No partners yet.')
  })
  it('a result or failure arriving after unmount is ignored', async () => {
    let resolve: (value: unknown) => void = () => undefined
    firestore.getDocs.mockReturnValueOnce(new Promise(done => { resolve = done }))
    let reject: (reason: unknown) => void = () => undefined
    firestore.getDocs.mockReturnValueOnce(new Promise((_done, fail) => { reject = fail }))
    const { effects, setters } = call()
    const cleanupRows = effects[0]() as () => void
    const cleanupPartners = effects[1]() as () => void
    cleanupRows()
    cleanupPartners()
    resolve(snapOf([{ entryId: 'x' }]))
    reject(new Error('denied'))
    await flush()
    expect(setters[ROWS]).not.toHaveBeenCalled()
    expect(setters[ERROR]).not.toHaveBeenCalledWith('Could not load check-ins')
  })
  it('a new range clears a previous error before loading', async () => {
    firestore.getDocs.mockResolvedValue(snapOf([]))
    const { effects, setters } = call({ [ERROR]: 'Could not load check-ins' })
    effects[0]()
    expect(setters[ERROR]).toHaveBeenCalledWith('')
  })
})

describe('I1.1 edge, register: CSV via checkinCsv', () => {
  // The file now follows the export permit: it arrives after a call and ends with the server's watermark line.
  async function download(rows: Row[], from = '2026-12-19', to = '2026-12-19') {
    const blobs: Blob[] = []
    const link = { href: '', download: '', click: vi.fn() }
    vi.stubGlobal('document', { createElement: vi.fn(() => Object.assign(link, { remove: () => {} })), body: { appendChild: () => {} } })
    const create = vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => { blobs.push(blob as Blob); return 'blob:x' })
    const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    const { tree } = call({ [FROM]: from, [TO]: to, [ROWS]: rows })
    await buttons(tree, 'Download CSV')[0].props.onClick()
    const revoked = revokeObjectURL.mock.calls.map(args => args[0])
    create.mockRestore()
    revokeObjectURL.mockRestore()
    return { blob: blobs[0], link, revoked }
  }
  it('the file is exactly checkinCsv(rows) as UTF-8 CSV, downloaded and the URL released', async () => {
    const rows: Row[] = [{ entryId: 'SRP-D-261219-101500', date: '2026-12-19', name: 'Ravi', mobile: '9876543210' }]
    const { blob, link, revoked } = await download(rows)
    expect(await blob.text()).toContain(checkinCsv(rows))
    expect((await blob.text()).slice(checkinCsv(rows).length)).toBe('Exported by Boss\r\n')
    expect(blob.type).toBe('text/csv;charset=utf-8')
    expect(link.click).toHaveBeenCalledTimes(1)
    expect(revoked).toEqual(['blob:x'])
  })
  it('formula injection in visitor fields is neutralised in the file', async () => {
    const rows: Row[] = [{ entryId: 'SRP-D-261219-101500', name: '=HYPERLINK("http://evil","x")', mobile: '+919876543210', remarks: '@SUM(A1)', organisation: '\t-1+1', email: ' =1+1' }]
    const text = await (await download(rows)).blob.text()
    expect(text).not.toMatch(/(^|,)=HYPERLINK/m)
    expect(text).toContain(`"'=HYPERLINK(""http://evil"",""x"")"`)
    expect(text).not.toMatch(/(^|,)@SUM/m)
    expect(text).not.toMatch(/(^|,)\t-1/m)
    expect(text).not.toMatch(/(^|,) =1\+1/m)
  })
  it('one day names the file by that day; a range names both ends', async () => {
    expect((await download([{ entryId: 'a' }])).link.download).toBe('gre-checkins-2026-12-19.csv')
    expect((await download([{ entryId: 'a' }], '2026-12-01', '2026-12-19')).link.download).toBe('gre-checkins-2026-12-01-to-2026-12-19.csv')
    expect(registerFilename('2026-12-19', '2026-12-19')).toBe('gre-checkins-2026-12-19.csv')
  })
  it('there is nothing to download with no rows', () => {
    expect(buttons(call({ [ROWS]: [] }).tree, 'Download CSV')[0].props.disabled).toBe(true)
  })
})

describe('I1.1 edge, register: "Add to channel partner list"', () => {
  const partner = (extra: Partial<Row> = {}): Row => ({ entryId: '9876543210', name: 'Kiran', company: 'Acme Realty', phone: '9876543210', visitCount: 2, ...extra })
  function add(company: string, loaded: Settings, current: Settings = loaded) {
    const { tree, save, notify } = call({ [PARTNERS]: [partner({ company })] }, loaded)
    const button = buttons(tree, 'Add to channel partner list')[0]
    button.props.onClick()
    const change = save.mock.calls[0][0] as (value: Settings) => Settings
    return { result: change(current), change, notify }
  }
  it('appends the trimmed company once with a fresh custom id', () => {
    const { result, notify } = add('  Acme Realty  ', settingsWithPartners([]))
    expect(result.lists.channelPartners.map(item => item.label)).toEqual(['Acme Realty'])
    expect(result.lists.channelPartners[0].id).toMatch(CUSTOM_ID)
    expect(result.lists.channelPartners[0].active).toBe(true)
    expect(notify).toHaveBeenCalledWith('Added to channel partner list')
  })
  it('never wipes existing partners or other lists', () => {
    const loaded = settingsWithPartners(['Alpha Homes', 'Beta Estates', 'Gamma'])
    const { result } = add('Acme Realty', loaded)
    expect(result.lists.channelPartners.map(item => item.label)).toEqual(['Alpha Homes', 'Beta Estates', 'Gamma', 'Acme Realty'])
    expect(result.lists.channelPartners.slice(0, 3)).toEqual(loaded.lists.channelPartners)
    expect(result.lists.custom).toEqual(loaded.lists.custom)
    expect(result.lists.sources).toEqual(loaded.lists.sources)
    expect(result.gre).toEqual(loaded.gre)
  })
  it('a company already in the list (different case and spacing) shows a tag instead of the button', () => {
    const { tree } = call({ [PARTNERS]: [partner({ company: ' acme REALTY ' })] }, settingsWithPartners(['Acme Realty']))
    expect(buttons(tree, 'Add to channel partner list')).toHaveLength(0)
    expect(textOf(tree)).toContain('In channel partner list')
  })
  it('a partner the server marked inCpList shows the tag', () => {
    const { tree } = call({ [PARTNERS]: [partner({ inCpList: true })] }, settingsWithPartners([]))
    expect(buttons(tree, 'Add to channel partner list')).toHaveLength(0)
  })
  it('if another admin added it meanwhile, the save skips the case-insensitive duplicate', () => {
    const { result } = add('Acme Realty', settingsWithPartners([]), settingsWithPartners(['ACME realty']))
    expect(result.lists.channelPartners.map(item => item.label)).toEqual(['ACME realty'])
  })
  it('a double click adds it once', () => {
    const { result, change } = add('Acme Realty', settingsWithPartners(['Alpha Homes']))
    const twice = change({ ...DEFAULT_CRM_SETTINGS, lists: result.lists })
    expect(twice.lists.channelPartners.map(item => item.label)).toEqual(['Alpha Homes', 'Acme Realty'])
  })
  it('a partner with no company cannot be added', () => {
    const { tree } = call({ [PARTNERS]: [partner({ company: '' })] }, settingsWithPartners([]))
    expect(buttons(tree, 'Add to channel partner list')[0].props.disabled).toBe(true)
  })
  it('a whitespace-only company cannot be added', () => {
    const { tree } = call({ [PARTNERS]: [partner({ company: '   ' })] }, settingsWithPartners([]))
    expect(buttons(tree, 'Add to channel partner list')[0].props.disabled).toBe(true)
  })
  it('even if a whitespace-only company is submitted, the list is left as it was', () => {
    const loaded = settingsWithPartners(['Alpha Homes'])
    const { result } = add('   ', loaded)
    expect(result.lists.channelPartners).toEqual(loaded.lists.channelPartners)
  })
  it('partners are read from crm_channel_partners (capped)', async () => {
    firestore.getDocs.mockResolvedValue(snapOf([partner()]))
    const { effects, setters } = call()
    effects[1]()
    await flush()
    expect(lastQuery()[0].path).toBe('crm_channel_partners')
    expect(setters[PARTNERS]).toHaveBeenCalledWith([expect.objectContaining({ entryId: '9876543210', company: 'Acme Realty' })])
  })
})

describe('I1.1 edge, register: admin-only visibility (§12 Q5)', () => {
  it('greSections registers gre-register second, and the settings page lists it once', () => {
    expect(greSections[1]).toMatchObject({ id: 'gre-register', title: 'GRE check-ins', component: GreRegisterSection })
    expect(SECTIONS.filter(section => section.id === 'gre-register')).toHaveLength(1)
  })
  it('sections declare no roles: the whole CRM Settings tab is the gate, and only admin gets it (never gre-desk)', () => {
    expect(Object.keys(greSections[1]).sort()).toEqual(['component', 'id', 'title'])
    const withCrmTab = ROLES.filter(role => settingsTabsFor(role).some(tab => tab.id === 'crm')).map(role => role.id)
    expect(withCrmTab).toEqual(['admin'])
    expect(settingsTabsFor(ROLES.find(role => role.id === 'gre-desk') as (typeof ROLES)[number])).toEqual([])
  })
  it('the section says it is admin only', () => {
    expect(textOf(call().tree)).toContain('Visible to admins only.')
  })
})
