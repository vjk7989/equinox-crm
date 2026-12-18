import { beforeEach, describe, expect, it, vi } from 'vitest'

const fs = vi.hoisted(() => ({ getDocs: vi.fn(), where: vi.fn((...args: unknown[]) => ({ where: args })), orderBy: vi.fn((...args: unknown[]) => ({ orderBy: args })), limit: vi.fn((n: number) => ({ limit: n })), query: vi.fn((...args: unknown[]) => ({ query: args })), collection: vi.fn(() => 'calls') }))
vi.mock('firebase/firestore', () => fs)
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))

import { ROLES } from '../auth/roles'
import { callColumns, callStatus, DEFAULT_FILTERS, EXEC_FETCH_LIMIT, fetchCalls, filterCalls, normalizeCall, seesAllCalls } from './callLogs'
import { DEFAULT_TELEPHONY, sanitizeTelephony } from './crmSettings'
import { toCsv } from './csvExport'
import { canHearRecordings, mcubeErrorMessage, readMcubeCall } from './mcube'
import { sanitizeTelephony as serverSanitize } from '../../functions/src/mcubeLib'

const role = (id: string) => ROLES.find(item => item.id === id)!
const base = { direction: 'outbound', customerNumber: '9876543210', lead: 'Asha', exec: 'Ravi', execEmail: 'ravi@x.com', startedAt: '2026-12-18T05:00:00.000Z', durationSec: 75, recordingUrl: 'https://r/a.mp3' }

describe('callStatus: every server status × MCube dialstatus', () => {
  it.each([
    ['initiated', '', 'Calling…'],
    ['ringing', '', 'Calling…'],
    ['in-progress', '', 'In progress'],
    ['completed', 'ANSWER', 'Answered'],
    ['completed', '', 'Answered'],
    ['missed', 'Executive Busy', 'Missed'],
    ['missed', 'CANCEL', 'Missed'],
    ['missed', 'NoAnswer', 'Missed'],
    ['no-answer', 'Executive Busy', 'Busy'],
    ['no-answer', 'EXECUTIVE BUSY', 'Busy'],
    ['no-answer', 'Executive Busy ', 'Busy'],
    ['no-answer', 'executive  busy', 'Busy'],
    ['no-answer', 'Busy', 'Busy'],
    ['no-answer', 'BUSY', 'Busy'],
    ['no-answer', 'CANCEL', 'Cancelled'],
    ['no-answer', 'cancel', 'Cancelled'],
    ['no-answer', 'NoAnswer', 'No answer'],
    ['no-answer', 'No Answer', 'No answer'],
    ['no-answer', '', 'No answer'],
    ['no-answer', 'SOMETHING NEW', 'No answer'],
    ['', '', 'Not answered'],
    [undefined, undefined, 'Not answered'],
  ])('status %j + dialstatus %j → %s', (status, dialstatus, expected) => {
    expect(callStatus({ status, dialstatus })).toBe(expected)
  })

  it('an On Call event with dialstatus ANSWER (server status in-progress) shows as In progress', () => {
    expect(callStatus({ status: 'in-progress', dialstatus: 'ANSWER' })).toBe('In progress')
  })

  it('a call MCube refused (status failed) shows as Failed', () => {
    expect(callStatus({ status: 'failed' })).toBe('Failed')
  })

  it('"ANSWERED" is Answered in the UI though the server treats only ANSWER as answered (status no-answer)', () => {
    expect(callStatus({ status: 'no-answer', dialstatus: 'ANSWERED' })).toBe('Answered')
  })

  it('non-string fields do not throw', () => {
    expect(callStatus({ status: 5, dialstatus: { x: 1 } })).toBe('Not answered')
  })
})

describe('normalizeCall', () => {
  it('hides a merged pre-call record but keeps one whose mergedInto is empty or not a string', () => {
    expect(normalizeCall('a', { ...base, mergedInto: 'MC-1' })).toBeNull()
    expect(normalizeCall('a', { ...base, mergedInto: '' })).not.toBeNull()
    expect(normalizeCall('a', { ...base, mergedInto: true })).not.toBeNull()
  })

  it.each([
    ['https://s3.ap-south-1.amazonaws.com/a.wav', 'https://s3.ap-south-1.amazonaws.com/a.wav'],
    ['HTTPS://X/a.wav', 'HTTPS://X/a.wav'],
    ['http://x/a.wav', 'http://x/a.wav'],
    ['', ''],
    ['javascript:alert(1)', ''],
    ['data:audio/wav;base64,AAAA', ''],
    ['ftp://x/a.wav', ''],
    [' https://x/a.wav', ''],
    ['//x/a.wav', ''],
  ])('recording %j → %j', (recordingUrl, expected) => {
    expect(normalizeCall('a', { ...base, recordingUrl })!.recordingUrl).toBe(expected)
  })

  it.each([[-5, 0], [Number.NaN, 0], ['41', 41], [41.6, 42], [null, 0], [Infinity, 0]])('durationSec %j → %i', (durationSec, expected) => {
    expect(normalizeCall('a', { ...base, durationSec })!.durationSec).toBe(expected)
  })

  it('falls back to createdAt when startedAt is missing, and to agentName when exec is missing; lower-cases execEmail', () => {
    const call = normalizeCall('a', { createdAt: '2026-12-18T01:00:00.000Z', agentName: 'MCube Agent', execEmail: 'Ravi@X.com' })!
    expect(call).toMatchObject({ at: '2026-12-18T01:00:00.000Z', agent: 'MCube Agent', agentEmail: 'ravi@x.com', direction: 'outbound', status: 'Not answered' })
  })

  it('a call with an unparseable time is dropped by the date filter rather than crashing', () => {
    const call = normalizeCall('a', { ...base, startedAt: 'garbage' })!
    expect(filterCalls([call], DEFAULT_FILTERS, new Date('2026-12-18T10:00:00.000Z'))).toEqual([])
  })
})

describe('fetchCalls query shape', () => {
  beforeEach(() => { Object.values(fs).forEach(fn => fn.mockClear()); fs.getDocs.mockResolvedValue({ size: 0, docs: [] }) })

  it('an executive filters by their trimmed lower-case execEmail only, capped at the exec limit, with no range or ordering', async () => {
    await fetchCalls({ role: role('executive'), email: '  Ravi@X.COM ', filters: { ...DEFAULT_FILTERS, range: 'today', status: 'Missed', direction: 'inbound' }, pages: 9 })
    expect(fs.where).toHaveBeenCalledTimes(1)
    expect(fs.where).toHaveBeenCalledWith('execEmail', '==', 'ravi@x.com')
    expect(fs.orderBy).not.toHaveBeenCalled()
    expect(fs.limit).toHaveBeenCalledWith(EXEC_FETCH_LIMIT)
  })

  it('accounts and hr roles never get the unfiltered admin query', async () => {
    for (const id of ['accounts', 'hr']) {
      fs.where.mockClear()
      expect(seesAllCalls(role(id))).toBe(false)
      await fetchCalls({ role: role(id), email: 'z@x.com', filters: DEFAULT_FILTERS, pages: 1 })
      expect(fs.where).toHaveBeenCalledWith('execEmail', '==', 'z@x.com')
    }
  })

  it('an executive never sees "load more" even when the cap is hit; merged rows are dropped', async () => {
    const docs = Array.from({ length: EXEC_FETCH_LIMIT }, (_, index) => ({ id: `c${index}`, data: () => ({ ...base, ...(index % 2 ? { mergedInto: 'MC-x' } : {}) }) }))
    fs.getDocs.mockResolvedValue({ size: docs.length, docs })
    const result = await fetchCalls({ role: role('executive'), email: 'ravi@x.com', filters: DEFAULT_FILTERS, pages: 1 })
    expect(result.more).toBe(false)
    expect(result.calls).toHaveLength(EXEC_FETCH_LIMIT / 2)
  })

  it('admin custom range with only "to" set adds one upper bound', async () => {
    await fetchCalls({ role: role('admin'), email: 'a@x.com', filters: { ...DEFAULT_FILTERS, range: 'custom', from: '', to: '2026-12-18' }, pages: 1 })
    expect(fs.where).toHaveBeenCalledTimes(1)
    expect(fs.where).toHaveBeenCalledWith('createdAt', '<', '2026-12-18T18:30:00.000Z')
  })
})

describe('CSV export', () => {
  const row = (extra: Record<string, unknown>) => normalizeCall('1', { ...base, ...extra })!
  const lines = (csv: string) => csv.split('\r\n')

  it.each([
    ['=HYPERLINK("http://evil","x")', `"'=HYPERLINK(""http://evil"",""x"")"`],
    ['+cmd|calc', "'+cmd|calc"],
    ['-2+3', "'-2+3"],
    ['@SUM(A1)', "'@SUM(A1)"],
    ['\t=1', "'\t=1"],
    ['Smith, Jr', '"Smith, Jr"'],
    ['Say "hi"', '"Say ""hi"""'],
    ['Line\nbreak', '"Line\nbreak"'],
  ])('lead name %j → cell %s', (lead, cell) => {
    expect(toCsv(callColumns(false), [row({ lead })])).toContain(`,${cell},9876543210,`)
  })

  it('a formula in the agent name and a raw +91 customer number are neutralised', () => {
    const csv = toCsv(callColumns(false), [row({ exec: '=1+1', customerNumber: '+919876543210' })])
    expect(csv).toContain(",'+919876543210,'=1+1,")
  })

  it('a formula-looking recording URL is neutralised, and the column exists only when recordings are visible', () => {
    expect(lines(toCsv(callColumns(true), [row({})]))[0].endsWith('Recording URL')).toBe(true)
    expect(lines(toCsv(callColumns(false), [row({})]))[0]).not.toContain('Recording')
    expect(toCsv(callColumns(false), [row({})])).not.toContain('https://r/a.mp3')
  })

  it('every row has the same number of columns as the header', () => {
    const csv = toCsv(callColumns(true), [row({ lead: 'a,b', exec: 'c"d' }), row({ lead: '' })])
    expect(csv.endsWith('\r\n')).toBe(true)
    expect(lines(csv).filter(Boolean)).toHaveLength(3)
  })
})

describe('recording visibility per role', () => {
  it.each([
    ['team', false, true], ['team', true, true], ['managers', false, false], ['managers', true, true],
  ] as const)('visibleTo=%s, manager/admin=%s → %s', (recordingsVisibleTo, wide, expected) => {
    expect(canHearRecordings({ ...DEFAULT_TELEPHONY, recordingsVisibleTo }, wide)).toBe(expected)
  })

  it('an unknown stored value falls back to team (everyone may hear)', () => {
    expect(sanitizeTelephony({ recordingsVisibleTo: 'nobody' }).recordingsVisibleTo).toBe('team')
    expect(sanitizeTelephony({ recordingsVisibleTo: 'MANAGERS' }).recordingsVisibleTo).toBe('team')
  })

  it('the timeline reader also refuses non-http recording URLs', () => {
    expect(readMcubeCall({ mcubeCallId: '1', recordingUrl: 'javascript:alert(1)' })!.recordingUrl).toBe('')
    expect(readMcubeCall({ mcubeCallId: '' })).toBeNull()
    expect(readMcubeCall(null)).toBeNull()
  })
})

describe('mcubeErrorMessage', () => {
  it('strips the SDK prefix and hides the bare "internal" text', () => {
    expect(mcubeErrorMessage(new Error('functions/failed-precondition: No MCube phone number is set'))).toBe('No MCube phone number is set')
    expect(mcubeErrorMessage(new Error('internal'))).toBe('Could not start the call. Try again.')
    expect(mcubeErrorMessage(new Error('INTERNAL'))).toBe('Could not start the call. Try again.')
    expect(mcubeErrorMessage('string')).toBe('Could not start the call. Try again.')
    expect(mcubeErrorMessage(null)).toBe('Could not start the call. Try again.')
  })
})

describe('telephony settings sanitizer (client)', () => {
  it('keeps duplicate numbers like the server (the settings page blocks saving them)', () => {
    expect(sanitizeTelephony({ agents: { 'a@x.com': '9000000001', 'b@x.com': '9000000001' } }).agents).toEqual({ 'a@x.com': '9000000001', 'b@x.com': '9000000001' })
  })

  it.each(['90000000012', '900000000', 'abcdefghij', null])('agent number %j is dropped', number => {
    expect(sanitizeTelephony({ agents: { 'a@x.com': number } }).agents).toEqual({})
  })

  it.each(['+919000000001', '09000000001', '90000 00001', 9000000001])('agent number %j is normalised to 9000000001', number => {
    expect(sanitizeTelephony({ agents: { 'a@x.com': number } }).agents).toEqual({ 'a@x.com': '9000000001' })
  })

  it('trims a 10-digit number and lower-cases and trims emails; an empty email key is dropped', () => {
    expect(sanitizeTelephony({ agents: { ' A@X.Com ': ' 9000000001 ', '  ': '9000000002' } }).agents).toEqual({ 'a@x.com': '9000000001' })
  })

  it('two keys that differ only by case collapse to one; the later number wins', () => {
    expect(sanitizeTelephony({ agents: { 'A@x.com': '9000000001', 'a@x.com': '9000000002' } }).agents).toEqual({ 'a@x.com': '9000000002' })
  })

  it.each([[0, 1], [1, 1], [168, 168], [169, 169], [720, 720], [721, 720], [1.4, 1], [2.6, 3], ['5', 1], [Number.NaN, 1], [-3, 1]])('dueInHours %j → %i', (dueInHours, expected) => {
    expect(sanitizeTelephony({ missedCallTask: { dueInHours } }).missedCallTask.dueInHours).toBe(expected)
  })

  it('missing or junk input gives the defaults, with telephony off', () => {
    for (const raw of [undefined, null, 'x', [], { enabled: 'true' }]) expect(sanitizeTelephony(raw)).toEqual(DEFAULT_TELEPHONY)
  })
})

describe('client and server sanitizers agree', () => {
  it('agree on clean input', () => {
    const raw = { enabled: true, agents: { 'a@x.com': '9000000001' }, missedCallTask: { dueInHours: 24 } }
    expect(serverSanitize(raw)).toEqual(sanitizeTelephony(raw))
  })
  // The client uses the server sanitizer itself, so these cannot drift.
  it('agree: dueInHours above 168 (server keeps up to 720, client resets to 1)', () => {
    expect(serverSanitize({ missedCallTask: { dueInHours: 200 } })).toEqual(sanitizeTelephony({ missedCallTask: { dueInHours: 200 } }))
  })
  it('agree: dueInHours as a string (client accepts "5", server falls back to 1)', () => {
    expect(serverSanitize({ missedCallTask: { dueInHours: '5' } })).toEqual(sanitizeTelephony({ missedCallTask: { dueInHours: '5' } }))
  })
  it('agree: +91 agent numbers (server normalises, client drops)', () => {
    const raw = { agents: { 'a@x.com': '+91 90000 00001' } }
    expect(serverSanitize(raw)).toEqual(sanitizeTelephony(raw))
  })
  it('agree: duplicate agent numbers (server keeps both, client keeps the first)', () => {
    const raw = { agents: { 'a@x.com': '9000000001', 'b@x.com': '9000000001' } }
    expect(serverSanitize(raw)).toEqual(sanitizeTelephony(raw))
  })
})
