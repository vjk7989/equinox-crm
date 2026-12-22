import { beforeEach, describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({ on: false, dirty: false, slots: [] as any[], next: 0 }))
vi.mock('react', async original => {
  const actual = await original<typeof import('react')>()
  const same = (a: unknown[], b: unknown[]) => a.every((value, index) => value === b[index])
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hooks.on) return actual.useState(initial)
      const at = hooks.next++
      if (!(at in hooks.slots)) hooks.slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      return [hooks.slots[at], (value: unknown) => { hooks.slots[at] = typeof value === 'function' ? (value as (current: unknown) => unknown)(hooks.slots[at]) : value; hooks.dirty = true }]
    },
    useRef: (initial: unknown) => { if (!hooks.on) return actual.useRef(initial); const at = hooks.next++; return (hooks.slots[at] ??= { current: initial }) },
    useMemo: (make: () => unknown, deps: unknown[]) => (hooks.on ? make() : actual.useMemo(make, deps)),
    useEffect: (effect: () => void | (() => void), deps: unknown[]) => {
      if (!hooks.on) return actual.useEffect(effect, deps)
      const at = hooks.next++
      const last = hooks.slots[at]
      if (last && same(last.deps, deps)) return
      last?.stop?.()
      hooks.slots[at] = { deps, stop: effect() }
    },
  }
})

type Constraint = [string, string, string]
type Read = { name: string; dates: string[]; resolve: (rows: object[]) => void; reject: () => void }
const reads: Read[] = []
const records: Record<string, object[]> = {}
vi.mock('firebase/firestore', async original => ({
  ...(await original<object>()),
  collection: (_db: unknown, name: string) => name,
  where: (...args: Constraint) => args,
  query: (name: string, ...constraints: Constraint[]) => ({ name, constraints }),
  getDocs: ({ name, constraints }: { name: string; constraints: Constraint[] }) => new Promise((resolve, reject) => {
    const answer = (rows: object[]) => resolve({ docs: rows.map((row, index) => ({ id: (row as { id?: string }).id ?? String(index), data: () => row })) })
    const read = { name, dates: constraints.map(item => item[2]), resolve: answer, reject: () => reject(new Error('offline')) }
    reads.push(read)
    if (name !== 'meta_ad_stats' && records[name]) answer(records[name])
  }),
}))
vi.mock('firebase/functions', async original => ({ ...(await original<object>()), httpsCallable: () => async () => ({ data: { fetched: 1, written: 1 } }) }))
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {} }))
vi.mock('../crm/crmSettings', async original => { const actual = await original<{ DEFAULT_CRM_SETTINGS: object }>(); return { ...actual, useCrmSettings: () => actual.DEFAULT_CRM_SETTINGS } })

const { MetaAds, defaultRange, withVisits } = await import('./MetaAds')
const { summarize } = await import('../../functions/src/metaAdsLib')

const walk = (node: any, out: any[] = []): any[] => {
  if (Array.isArray(node)) node.forEach(child => walk(child, out))
  else if (node && typeof node === 'object' && 'props' in node) { out.push(node); walk(node.props.children, out) }
  return out
}
const textOf = (node: any): string => (Array.isArray(node) ? node.map(textOf).join('') : node && typeof node === 'object' ? textOf(node.props?.children) : node === undefined || node === null || typeof node === 'boolean' ? '' : String(node))
const flush = () => new Promise(resolve => setTimeout(resolve, 0))
async function draw() {
  let view: any
  do { await flush(); hooks.dirty = false; hooks.next = 0; hooks.on = true; try { view = MetaAds() } finally { hooks.on = false } await flush() } while (hooks.dirty)
  return walk(view)
}
const setDate = async (which: 0 | 1, value: string) => { (await draw()).filter(item => item.type === 'input')[which].props.onChange({ target: { value } }); return draw() }
const stats = () => reads.filter(read => read.name === 'meta_ad_stats')
const stat = (date: string, campaignName: string) => ({ date, campaignId: campaignName, campaignName, adsetId: '', adsetName: '', adId: '', adName: '', spend: 100, metaLeads: 1 })
const shownNames = (view: any[]) => view.filter(item => item.type === 'tbody').flatMap(item => walk(item.props.children).filter(row => row.type === 'tr').map(row => textOf(row.props.children[0])))
const errorOf = (view: any[]) => view.find(item => item.type?.name === 'LoadError')

beforeEach(() => {
  hooks.slots = []; reads.length = 0
  Object.assign(records, { crm_leads: [], crm_visits: [], crm_deals: [] })
})

describe('India day boundaries', () => {
  it('today flips at 18:30 UTC and the range is 30 days long', () => {
    expect(defaultRange(new Date('2026-12-21T18:29:59Z'))).toEqual({ from: '2026-11-22', to: '2026-12-21' })
    expect(defaultRange(new Date('2026-12-21T18:30:00Z'))).toEqual({ from: '2026-11-23', to: '2026-12-22' })
  })
  it('a lead made just after India midnight counts on the new day only', () => {
    const lead = (created: string) => withVisits([{ id: 'L', created, attribution: { campaignId: 'c' } }], new Map())
    const count = (created: string) => summarize([], lead(created), [], { from: '2026-12-01', to: '2026-12-01' }, 'campaign')[0]?.crmLeads ?? 0
    expect(['2026-11-30T18:29:59Z', '2026-11-30T18:30:00Z', '2026-12-01T18:29:59Z', '2026-12-01T18:30:00Z'].map(count)).toEqual([0, 1, 1, 0])
  })
})

describe('changing the range', () => {
  it('a slow answer for the old range never replaces the new one', async () => {
    await draw()
    await setDate(0, '2026-12-01')
    const [older, newer] = stats()
    const to = newer.dates[1]
    expect(newer.dates[0]).toBe('2026-12-01')
    newer.resolve([stat(to, 'New')])
    expect(shownNames(await draw())).toEqual(['New'])
    older.resolve([stat(to, 'Old')])
    expect(shownNames(await draw())).toEqual(['New'])
  })
  it('a late failure of the old range does not show an error over the new one', async () => {
    await draw()
    await setDate(0, '2026-12-01')
    const [older, newer] = stats()
    newer.resolve([stat(newer.dates[1], 'New')])
    await draw()
    older.reject()
    const view = await draw()
    expect(errorOf(view)).toBeUndefined()
    expect(shownNames(view)).toEqual(['New'])
  })
  it('hides the old figures and blocks the CSV while the new range loads', async () => {
    await draw()
    stats()[0].resolve([stat(stats()[0].dates[1], 'Old')])
    expect(shownNames(await draw())).toEqual(['Old'])
    const view = await setDate(0, '2026-12-01')
    expect(shownNames(view)).toEqual([])
    expect(view.filter(item => item.type === 'button').find(item => textOf(item) === 'CSV').props.disabled).toBe(true)
  })
  it('reads leads, visits and deals once across ranges, and again after Sync now', async () => {
    await draw()
    await setDate(0, '2026-12-01')
    await setDate(0, '2026-12-02')
    const leadReads = () => reads.filter(read => read.name === 'crm_leads').length
    expect([stats().length, leadReads()]).toEqual([3, 1])
    ;(await draw()).find(item => item.type === 'button').props.onClick()
    await draw()
    expect([stats().length, leadReads()]).toEqual([4, 2])
  })
  it('Retry after a failed lead read reads the leads again', async () => {
    delete records.crm_leads
    await draw()
    stats()[0].resolve([])
    reads.find(read => read.name === 'crm_leads')!.reject()
    const failed = errorOf(await draw())
    expect(failed).toBeDefined()
    records.crm_leads = []
    failed.props.onRetry()
    await draw()
    stats()[1].resolve([stat(stats()[1].dates[1], 'Back')])
    expect(shownNames(await draw())).toEqual(['Back'])
  })
  it('clearing a date never reads the whole stats collection', async () => {
    await draw()
    await setDate(0, '')
    expect(stats().every(read => read.dates[0] !== '')).toBe(true)
  })
})
