import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ collection: () => ({}), where: () => ({}), query: () => ({}), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))

const { slaState, parseService, parseDesignChange, quoteError, bySla } = await import('./serviceClient')
const NOW = Date.parse('2026-06-01T10:00:00Z')

describe('slaState', () => {
  it('is on time, due soon or overdue from targetAt', () => {
    expect(slaState('2026-06-03T10:00:00Z', false, NOW)).toBe('on-time')
    expect(slaState('2026-06-01T14:00:00Z', false, NOW)).toBe('due-soon')
    expect(slaState('2026-06-01T09:59:59Z', false, NOW)).toBe('overdue')
    expect(slaState('2026-06-01T10:00:00Z', false, NOW)).toBe('due-soon')
  })
  it('never calls a closed request late, and survives a missing target', () => {
    expect(slaState('2020-01-01T00:00:00Z', true, NOW)).toBe('closed')
    expect(slaState('', false, NOW)).toBe('none')
  })
})
describe('parsers', () => {
  it('reads a service request with history and survives junk', () => {
    const row = parseService('s1', { number: 'SR/1', targetAt: '2026-06-01T10:00:00Z', underDlp: true, history: [{ at: 'x', by: 'a@b.c', action: 'created', status: 'Open' }, null] })
    expect(row).toMatchObject({ id: 's1', number: 'SR/1', underDlp: true, archived: false })
    expect(row.history).toHaveLength(2)
    expect(parseService('x', {}).history).toEqual([])
  })
  it('sorts overdue before later targets and unknown last', () => {
    const rows = [parseService('c', {}), parseService('b', { targetAt: '2026-07-01T00:00:00Z' }), parseService('a', { targetAt: '2026-06-01T00:00:00Z' })]
    expect(rows.sort(bySla).map(row => row.id)).toEqual(['a', 'b', 'c'])
  })
  it('keeps the quote in paise and null when unquoted', () => {
    expect(parseDesignChange('d', { quotePaise: 150000, status: 'quoted' }).quotePaise).toBe(150000)
    expect(parseDesignChange('d', { quotePaise: null }).quotePaise).toBeNull()
  })
  it('checks the quote before sending', () => {
    expect(quoteError('')).not.toBe('')
    expect(quoteError('0')).not.toBe('')
    expect(quoteError('12.5')).not.toBe('')
    expect(quoteError('25000')).toBe('')
  })
})
