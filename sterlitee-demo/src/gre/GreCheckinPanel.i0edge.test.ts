import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Hook mode: call a component as a function, override its state and capture its effects without a DOM.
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
      return [index in hooks.overrides ? hooks.overrides[index] : initial, setter]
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
const storage = vi.hoisted(() => ({
  ref: vi.fn((_storage: unknown, path: string) => ({ path })),
  getDownloadURL: vi.fn(),
}))
vi.mock('firebase/firestore', () => firestore)
vi.mock('firebase/storage', () => storage)
vi.mock('../firebase', () => ({ db: {}, storage: {} }))

const { GreCheckinPanel, Portrait } = await import('./GreCheckinPanel')

type Row = Record<string, unknown> & { entryId: string }
type Props = { field: 'leadId' | 'visitId'; id: string; ownOnlyEmail?: string }
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
const snapOf = (rows: Row[]) => ({ docs: rows.map(({ entryId, ...data }) => ({ id: entryId, data: () => data })) })

function callPanel(props: Props, rows?: Row[]) {
  hooks = { calls: 0, overrides: rows ? { 0: rows } : {}, setters: {}, effects: [] }
  try {
    const tree = (GreCheckinPanel as unknown as (value: Props) => ReactElement | null)(props)
    return { tree, setRows: hooks.setters[0], effects: hooks.effects }
  } finally {
    hooks = null
  }
}
// Mounts the panel's load effect against the mocked getDocs and returns what it stored.
async function load(props: Props) {
  const { setRows, effects } = callPanel(props)
  const cleanup = effects[0]()
  await flush()
  return { setRows, cleanup, constraints: (firestore.query.mock.calls.slice(-1)[0].slice(1) as Record<string, unknown>[]) }
}
const findAll = (node: ReactNode, test: (element: ReactElement) => boolean, out: ReactElement[] = []): ReactElement[] => {
  if (Array.isArray(node)) { node.forEach(child => findAll(child, test, out)); return out }
  if (!isValidElement(node)) return out
  if (test(node)) out.push(node)
  findAll((node.props as { children?: ReactNode }).children, test, out)
  return out
}
// By type, not "any component": the masked Mobile line is a component too.
const portraitsOf = (tree: ReactElement) => findAll(tree, element => element.type === Portrait) as ReactElement<{ row: Row }>[]
function callPortrait(element: ReactElement<{ row: Row }>, url?: string | null) {
  hooks = { calls: 0, overrides: url === undefined ? {} : { 0: url }, setters: {}, effects: [] }
  try {
    const node = (element.type as (props: { row: Row }) => ReactElement)(element.props)
    return { node, setUrl: hooks.setters[0], effects: hooks.effects }
  } finally {
    hooks = null
  }
}
const html = (tree: ReactElement | null) => (tree ? renderToStaticMarkup(tree) : '')

const ROW: Row = {
  entryId: 'SRP-D-261219-101500', date: '19-Dec-2026', time: '10:15', category: 'direct', host: { name: 'Asha', email: 'asha@x.com' }, execEmail: 'asha@x.com',
  consent: { given: true, at: 'x' }, mobile: '9876543210', email: 'v@x.com', profession: 'Doctor', organisation: 'AIIMS', location: 'Gachibowli', purpose: 'Investment',
  budget: '₹4–4.5 Cr', configuration: '4BHK', possession: 'Ready to Move', source: 'Instagram', photo: { status: 'taken', path: 'gre-portraits/SRP-D-261219-101500/portrait.jpg' }, createdAt: { seconds: 1, nanoseconds: 0 },
}

beforeEach(() => {
  firestore.getDocs.mockReset()
  firestore.query.mockClear()
  storage.getDownloadURL.mockReset()
  storage.ref.mockClear()
})

describe('I0.1 edge: query shape', () => {
  for (const field of ['leadId', 'visitId'] as const) {
    it(`filters gre_checkins by ${field}, newest first, limit 5`, async () => {
      firestore.getDocs.mockResolvedValue(snapOf([]))
      const { constraints } = await load({ field, id: 'abc' })
      expect(firestore.collection).toHaveBeenLastCalledWith({}, 'gre_checkins')
      expect(constraints).toEqual([
        { op: 'where', field, cmp: '==', value: 'abc' },
        { op: 'orderBy', field: 'createdAt', dir: 'desc' },
        { op: 'limit', count: 5 },
      ])
    })
  }
  it('own-only adds execEmail == ownOnlyEmail', async () => {
    firestore.getDocs.mockResolvedValue(snapOf([]))
    const { constraints } = await load({ field: 'leadId', id: 'L1', ownOnlyEmail: 'asha@x.com' })
    expect(constraints).toContainEqual({ op: 'where', field: 'execEmail', cmp: '==', value: 'asha@x.com' })
    expect(constraints.filter(item => item.op === 'where')).toHaveLength(2)
  })
  it('without ownOnlyEmail there is no execEmail filter', async () => {
    firestore.getDocs.mockResolvedValue(snapOf([]))
    const { constraints } = await load({ field: 'leadId', id: 'L1' })
    expect(constraints.some(item => item.field === 'execEmail')).toBe(false)
  })
  // An empty string is treated as "not set"; the J0.1 rules still deny an executive the unfiltered read, so the panel then renders nothing.
  it('ownOnlyEmail "" is treated as unset (documents current behaviour)', async () => {
    firestore.getDocs.mockResolvedValue(snapOf([]))
    const { constraints } = await load({ field: 'leadId', id: 'L1', ownOnlyEmail: '' })
    expect(constraints.some(item => item.field === 'execEmail')).toBe(false)
  })
})

describe('I0.1 edge: empty and denied reads render nothing', () => {
  it('renders nothing before the read and with no rows', async () => {
    expect(callPanel({ field: 'leadId', id: 'L1' }).tree).toBeNull()
    firestore.getDocs.mockResolvedValue(snapOf([]))
    const { setRows } = await load({ field: 'leadId', id: 'L1' })
    expect(setRows).toHaveBeenCalledWith([])
    expect(callPanel({ field: 'leadId', id: 'L1' }, []).tree).toBeNull()
  })
  it('a permission-denied read stores no rows and renders nothing', async () => {
    firestore.getDocs.mockRejectedValue(Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }))
    const { setRows } = await load({ field: 'visitId', id: 'V1', ownOnlyEmail: 'other@x.com' })
    expect(setRows).toHaveBeenCalledTimes(1)
    expect(setRows).toHaveBeenCalledWith([])
  })
  it('a result arriving after unmount is ignored', async () => {
    let resolve: (value: unknown) => void = () => undefined
    firestore.getDocs.mockReturnValue(new Promise(done => { resolve = done }))
    const { setRows, effects } = callPanel({ field: 'leadId', id: 'L1' })
    const cleanup = effects[0]() as () => void
    cleanup()
    resolve(snapOf([ROW]))
    await flush()
    expect(setRows).not.toHaveBeenCalled()
  })
  it('a denial arriving after unmount is ignored', async () => {
    let reject: (reason: unknown) => void = () => undefined
    firestore.getDocs.mockReturnValue(new Promise((_done, fail) => { reject = fail }))
    const { setRows, effects } = callPanel({ field: 'leadId', id: 'L1' })
    ;(effects[0]() as () => void)()
    reject(new Error('denied'))
    await flush()
    expect(setRows).not.toHaveBeenCalled()
  })
  it('the doc id becomes entryId, overriding any entryId in the data', async () => {
    firestore.getDocs.mockResolvedValue({ docs: [{ id: 'SRP-C-261219-090000', data: () => ({ entryId: 'forged', category: 'cpCustomer' }) }] })
    const { setRows } = await load({ field: 'leadId', id: 'L1' })
    expect(setRows.mock.calls[0][0]).toEqual([{ entryId: 'SRP-C-261219-090000', category: 'cpCustomer' }])
  })
})

describe('I0.1 edge: row content', () => {
  it('shows date, time, category, host, consent and the KYC fields', () => {
    const out = html(callPanel({ field: 'leadId', id: 'L1' }, [ROW]).tree)
    for (const text of ['19-Dec-2026 10:15', 'Direct', 'Host: Asha', 'Consent: given', 'Mobile: 9876543210', 'Email: v@x.com', 'Profession: Doctor', 'Organisation: AIIMS', 'Location: Gachibowli', 'Purpose: Investment', 'Budget: ₹4–4.5 Cr', 'Configuration: 4BHK', 'Possession: Ready to Move', 'Heard about: Instagram']) {
      expect(out).toContain(text)
    }
  })
  it('maps the three categories to their names and shows an unknown category as-is', () => {
    const rows = ['direct', 'cpCustomer', 'cp', 'vip'].map((category, index) => ({ ...ROW, entryId: `E${index}`, category }))
    const out = html(callPanel({ field: 'leadId', id: 'L1' }, rows).tree)
    for (const text of ['Direct', 'CP Customer', 'Channel Partner', 'vip']) expect(out).toContain(text)
  })
  it('a row with prototype-named category does not resolve to an Object.prototype member', () => {
    const out = html(callPanel({ field: 'leadId', id: 'L1' }, [{ ...ROW, category: 'toString' }]).tree)
    expect(out).toContain('toString')
    expect(out).not.toContain('function')
  })
  it('missing host, consent not given, and empty KYC values', () => {
    const row: Row = { entryId: 'E1', date: '19-Dec-2026', time: '09:00', category: 'cp', consent: { given: false }, mobile: '', email: null }
    const out = html(callPanel({ field: 'leadId', id: 'L1' }, [row]).tree)
    expect(out).toContain('Host: -')
    expect(out).toContain('Consent: no')
    expect(out).not.toContain('Mobile:')
    expect(out).not.toContain('Email:')
  })
  it('a row with no consent object reads as no', () => {
    expect(html(callPanel({ field: 'leadId', id: 'L1' }, [{ entryId: 'E1' }]).tree)).toContain('Consent: no')
  })
  it('HTML in every displayed field is escaped', () => {
    const evil = '<img src=x onerror=alert(1)>'
    const row: Row = { ...ROW, date: evil, time: evil, category: evil, host: { name: evil }, mobile: evil, email: evil, profession: evil, organisation: evil, location: evil, purpose: evil, budget: evil, configuration: evil, possession: evil, source: evil }
    const out = html(callPanel({ field: 'leadId', id: 'L1' }, [row]).tree)
    expect(out).not.toContain('<img src=x')
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
  for (const createdAt of [undefined, null, 'not a date', 0, -1, Number.NaN, { seconds: Number.NaN }, { toDate: () => new Date('x') }, []]) {
    it(`a bad createdAt ${JSON.stringify(createdAt) ?? String(createdAt)} still renders`, () => {
      const out = html(callPanel({ field: 'leadId', id: 'L1' }, [{ ...ROW, createdAt }]).tree)
      expect(out).toContain('19-Dec-2026 10:15')
      expect(out).not.toContain('Invalid Date')
    })
  }
  it('renders one block per row, up to the five returned', () => {
    const rows = Array.from({ length: 5 }, (_, index) => ({ ...ROW, entryId: `E${index}` }))
    const { tree } = callPanel({ field: 'leadId', id: 'L1' }, rows)
    expect(portraitsOf(tree!)).toHaveLength(5)
  })
})

describe('I0.1 edge: portraits', () => {
  const portraitFor = (photo: unknown, entryId = 'SRP-D-261219-101500') => portraitsOf(callPanel({ field: 'leadId', id: 'L1' }, [{ ...ROW, entryId, photo }]).tree!)[0]

  it('a taken portrait loads gre-portraits/{entryId}/portrait.jpg and shows the image', async () => {
    storage.getDownloadURL.mockResolvedValue('https://storage/p.jpg')
    const element = portraitFor({ status: 'taken' })
    const { setUrl, effects } = callPortrait(element)
    effects[0]()
    await flush()
    expect(storage.ref).toHaveBeenCalledWith({}, 'gre-portraits/SRP-D-261219-101500/portrait.jpg')
    expect(setUrl).toHaveBeenCalledWith('https://storage/p.jpg')
    const shown = renderToStaticMarkup(callPortrait(element, 'https://storage/p.jpg').node)
    expect(shown).toContain('src="https://storage/p.jpg"')
    expect(shown).toContain('alt="Visitor portrait"')
  })
  it('a taken portrait whose URL fails (denied or deleted) falls back to No photo', async () => {
    storage.getDownloadURL.mockRejectedValue(Object.assign(new Error('denied'), { code: 'storage/unauthorized' }))
    const element = portraitFor({ status: 'taken' })
    const { setUrl, effects } = callPortrait(element)
    effects[0]()
    await flush()
    expect(setUrl).toHaveBeenCalledWith(null)
    expect(renderToStaticMarkup(callPortrait(element, null).node)).toContain('No photo')
  })
  it('while a taken portrait loads it shows No photo, not a broken image', () => {
    expect(renderToStaticMarkup(callPortrait(portraitFor({ status: 'taken' })).node)).toContain('No photo')
  })
  it('a portrait URL arriving after unmount is ignored', async () => {
    let resolve: (value: string) => void = () => undefined
    storage.getDownloadURL.mockReturnValue(new Promise<string>(done => { resolve = done }))
    const { setUrl, effects } = callPortrait(portraitFor({ status: 'taken' }))
    ;(effects[0]() as () => void)()
    resolve('https://late')
    await flush()
    expect(setUrl).not.toHaveBeenCalled()
  })
  it('the storage path uses the doc id, not a path field on the row', async () => {
    storage.getDownloadURL.mockResolvedValue('u')
    const { effects } = callPortrait(portraitFor({ status: 'taken', path: 'call-recordings/secret.mp3' }, 'SRP-P-261219-120000'))
    effects[0]()
    await flush()
    expect(storage.ref).toHaveBeenCalledWith({}, 'gre-portraits/SRP-P-261219-120000/portrait.jpg')
  })
  it('declined shows "Declined by visitor" and never touches storage', () => {
    const { node, effects } = callPortrait(portraitFor({ status: 'declined' }))
    effects.forEach(effect => effect())
    expect(renderToStaticMarkup(node)).toContain('Declined by visitor')
    expect(storage.getDownloadURL).not.toHaveBeenCalled()
  })
  for (const photo of [undefined, null, {}, { status: 'not-permitted' }, { status: 'upload-failed' }, { status: 'TAKEN' }, 'taken']) {
    it(`photo ${JSON.stringify(photo) ?? 'undefined'} shows "No photo" and never touches storage`, () => {
      const { node, effects } = callPortrait(portraitFor(photo))
      effects.forEach(effect => effect())
      expect(renderToStaticMarkup(node)).toContain('No photo')
      expect(storage.getDownloadURL).not.toHaveBeenCalled()
    })
  }
  it('a URL with quotes is escaped in the src attribute', () => {
    const out = renderToStaticMarkup(callPortrait(portraitFor({ status: 'taken' }), 'https://x/"><script>1</script>').node)
    expect(out).not.toContain('<script>')
  })
})
