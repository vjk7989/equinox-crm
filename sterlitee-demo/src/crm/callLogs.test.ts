import { beforeEach, describe, expect, it, vi } from 'vitest'

const fs = vi.hoisted(() => ({ getDocs: vi.fn(), where: vi.fn((...args: unknown[]) => ({ where: args })), orderBy: vi.fn((...args: unknown[]) => ({ orderBy: args })), limit: vi.fn((n: number) => ({ limit: n })), query: vi.fn((...args: unknown[]) => ({ query: args })), collection: vi.fn(() => 'calls') }))
vi.mock('firebase/firestore', () => fs)
vi.mock('../firebase', () => ({ db: {} }))

import { ROLES, canView, PAGE_LABELS } from '../auth/roles'
import { agentOptions, callColumns, callDuration, callStatus, DEFAULT_FILTERS, fetchCalls, filterCalls, fmtCallTime, isMissedInbound, normalizeCall, rangeBounds, seesAllCalls } from './callLogs'
import { toCsv } from './csvExport'

const role = (id: string) => ROLES.find(item => item.id === id)!
const make = (id: string, extra: Record<string, unknown> = {}) => normalizeCall(id, { direction: 'outbound', status: 'completed', dialstatus: 'ANSWER', customerNumber: '9876543210', lead: 'Asha', exec: 'Ravi', execEmail: 'Ravi@x.com', startedAt: '2026-12-18T05:00:00.000Z', durationSec: 75, recordingUrl: 'https://r/a.mp3', ...extra })!
const NOW = new Date('2026-12-18T10:00:00.000Z')

describe('role gating', () => {
  it('admin and manager see all calls and the page; executives only their own; accounts and hr have no page', () => {
    expect(PAGE_LABELS['call-logs']).toBe('Call logs')
    expect(['admin', 'manager', 'executive'].map(id => canView(role(id), 'call-logs'))).toEqual([true, true, true])
    expect(canView(role('accounts'), 'call-logs')).toBe(false)
    expect(canView(role('hr'), 'call-logs')).toBe(false)
    expect([seesAllCalls(role('admin')), seesAllCalls(role('manager')), seesAllCalls(role('executive'))]).toEqual([true, true, false])
  })
})

describe('normalizing and status', () => {
  it('maps dial statuses and inbound misses', () => {
    expect(callStatus({ dialstatus: 'ANSWER' })).toBe('Answered')
    expect(callStatus({ status: 'missed', dialstatus: 'NoAnswer' })).toBe('Missed')
    expect(callStatus({ dialstatus: 'Executive Busy' })).toBe('Busy')
    expect(callStatus({ dialstatus: 'CANCEL' })).toBe('Cancelled')
    expect(callStatus({ status: 'no-answer', dialstatus: 'NoAnswer' })).toBe('No answer')
    expect(callStatus({ status: 'initiated' })).toBe('Calling…')
    expect(callStatus({})).toBe('Not answered')
  })
  it('hides merged pre-call records and tolerates missing fields', () => {
    expect(normalizeCall('x', { mergedInto: 'MC-1' })).toBeNull()
    const call = normalizeCall('y', { createdAt: '2026-12-18T01:00:00.000Z' })!
    expect(call).toMatchObject({ at: '2026-12-18T01:00:00.000Z', direction: 'outbound', customerNumber: '', durationSec: 0, recordingUrl: '' })
    expect(normalizeCall('z', { recordingUrl: 'javascript:1' })!.recordingUrl).toBe('')
    expect(isMissedInbound(make('m', { direction: 'inbound', status: 'missed', dialstatus: 'NoAnswer' }))).toBe(true)
  })
})

describe('formatting', () => {
  it('formats IST time and duration', () => {
    expect(fmtCallTime('2026-12-18T05:00:00.000Z')).toMatch(/18 Dec 2026.*10:30\s?am/i)
    expect(fmtCallTime('nope')).toBe('—')
    expect(callDuration(make('a'))).toBe('1:15')
    expect(callDuration(make('b', { dialstatus: 'NoAnswer', status: 'no-answer', durationSec: 0 }))).toBe('—')
  })
})

describe('filtering', () => {
  const calls = [
    make('1', { startedAt: '2026-12-18T05:00:00.000Z' }),
    make('2', { direction: 'inbound', status: 'missed', dialstatus: 'NoAnswer', startedAt: '2026-12-17T05:00:00.000Z', lead: '', customerNumber: '9000000001', exec: 'Meera', execEmail: 'meera@x.com' }),
    make('3', { startedAt: '2026-11-01T05:00:00.000Z' }),
  ]
  it('applies ranges in IST, newest first', () => {
    expect(filterCalls(calls, { ...DEFAULT_FILTERS, range: 'today' }, NOW).map(c => c.id)).toEqual(['1'])
    expect(filterCalls(calls, DEFAULT_FILTERS, NOW).map(c => c.id)).toEqual(['1', '2'])
    expect(filterCalls(calls, { ...DEFAULT_FILTERS, range: '30d' }, NOW).map(c => c.id)).toEqual(['1', '2'])
    expect(filterCalls(calls, { ...DEFAULT_FILTERS, range: 'custom', from: '2026-11-01', to: '2026-11-01' }, NOW).map(c => c.id)).toEqual(['3'])
    expect(rangeBounds({ ...DEFAULT_FILTERS, range: 'custom', from: '', to: '' }, NOW)).toEqual({ from: null, to: null })
  })
  it('filters by direction, status, agent and search', () => {
    expect(filterCalls(calls, { ...DEFAULT_FILTERS, direction: 'inbound' }, NOW).map(c => c.id)).toEqual(['2'])
    expect(filterCalls(calls, { ...DEFAULT_FILTERS, status: 'Missed' }, NOW).map(c => c.id)).toEqual(['2'])
    expect(filterCalls(calls, { ...DEFAULT_FILTERS, agent: 'meera@x.com' }, NOW).map(c => c.id)).toEqual(['2'])
    expect(filterCalls(calls, { ...DEFAULT_FILTERS, search: '90000' }, NOW).map(c => c.id)).toEqual(['2'])
    expect(filterCalls(calls, { ...DEFAULT_FILTERS, search: 'asha' }, NOW).map(c => c.id)).toEqual(['1'])
    expect(agentOptions(calls).map(a => a.name)).toEqual(['Meera', 'Ravi'])
  })
})

describe('csv', () => {
  it('exports rows, recording column only when allowed', () => {
    const csv = toCsv(callColumns(true), [make('1')])
    expect(csv).toContain('Recording URL')
    expect(csv).toContain('Asha,9876543210,Ravi,Answered,1:15')
    expect(toCsv(callColumns(false), [make('1')])).not.toContain('r/a.mp3')
  })
})

describe('fetchCalls', () => {
  beforeEach(() => { Object.values(fs).forEach(fn => 'mockClear' in fn && fn.mockClear()); fs.getDocs.mockResolvedValue({ size: 0, docs: [] }) })
  it('executives query only their own calls (equality only, no orderBy)', async () => {
    await fetchCalls({ role: role('executive'), email: 'Ravi@X.com', filters: DEFAULT_FILTERS, pages: 1 })
    expect(fs.where).toHaveBeenCalledWith('execEmail', '==', 'ravi@x.com')
    expect(fs.orderBy).not.toHaveBeenCalled()
  })
  it('managers get a date-bounded newest-first page that grows', async () => {
    await fetchCalls({ role: role('manager'), email: 'm@x.com', filters: DEFAULT_FILTERS, pages: 2 })
    expect(fs.where).toHaveBeenCalledWith('createdAt', '>=', expect.any(String))
    expect(fs.orderBy).toHaveBeenCalledWith('createdAt', 'desc')
    expect(fs.limit).toHaveBeenCalledWith(100)
  })
})
