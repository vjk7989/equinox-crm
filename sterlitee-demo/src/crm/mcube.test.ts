import { beforeEach, describe, expect, it, vi } from 'vitest'

const callable = vi.hoisted(() => vi.fn())
const failure = vi.hoisted(() => ({ error: null as Error | null }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn(() => callable) }))
vi.mock('../firebase', () => ({ functions: {} }))

import { httpsCallable } from 'firebase/functions'
import { DEFAULT_TELEPHONY } from './crmSettings'
import { agentNumberFor, canHearRecordings, canUseMcube, formatCallDuration, mcubeCallSummary, mcubeErrorMessage, readMcubeCall, startMcubeCall } from './mcube'

const on = { ...DEFAULT_TELEPHONY, enabled: true, agents: { 'a@x.com': '9876543210' } }

describe('mcube helper', () => {
  beforeEach(() => { callable.mockReset(); failure.error = null })

  it('needs telephony on and an agent number for the user (case-insensitive)', () => {
    expect(canUseMcube(on, 'A@X.com')).toBe(true)
    expect(canUseMcube(on, 'b@x.com')).toBe(false)
    expect(canUseMcube({ ...on, enabled: false }, 'a@x.com')).toBe(false)
    expect(agentNumberFor(on, 'a@x.com')).toBe('9876543210')
  })

  it('calls mcubeCall in the callable with the lead id', async () => {
    callable.mockResolvedValue({ data: { ok: true, callId: 'c1' } })
    expect(await startMcubeCall('L1')).toEqual({ ok: true, callId: 'c1' })
    expect(httpsCallable).toHaveBeenCalledWith(expect.anything(), 'mcubeCall')
    expect(callable).toHaveBeenCalledWith({ leadId: 'L1' })
  })

  it('returns the server message on failure', async () => {
    failure.error = new Error('functions/failed-precondition: Lead has no valid phone')
    callable.mockImplementation(() => Promise.reject(failure.error))
    expect(await startMcubeCall('L1')).toEqual({ ok: false, error: 'Lead has no valid phone' })
    expect(mcubeErrorMessage(new Error('internal'))).toBe('Could not start the call. Try again.')
    expect(mcubeErrorMessage('x')).toBe('Could not start the call. Try again.')
  })

  it('reads call meta tolerantly and summarises it', () => {
    expect(readMcubeCall(null)).toBeNull()
    expect(readMcubeCall({ outcome: 'Connected' })).toBeNull()
    const call = readMcubeCall({ mcubeCallId: 'X', direction: 'inbound', dialstatus: 'NoAnswer', durationSec: 0, recordingUrl: 'javascript:1', agent: 'Asha', extra: 1 })!
    expect(call.recordingUrl).toBe('')
    expect(mcubeCallSummary(call)).toBe('Inbound call · Missed · 0:00 · Asha')
    const answered = readMcubeCall({ mcubeCallId: 'Y', direction: 'outbound', dialstatus: 'ANSWER', durationSec: 125, recordingUrl: 'https://r/a.mp3' })!
    expect(mcubeCallSummary(answered)).toBe('Outbound call · Answered · 2:05')
    expect(answered.recordingUrl).toBe('https://r/a.mp3')
    expect(formatCallDuration(61)).toBe('1:01')
  })

  it('hides recordings from non-managers when set to managers', () => {
    expect(canHearRecordings(on, false)).toBe(true)
    expect(canHearRecordings({ ...on, recordingsVisibleTo: 'managers' }, false)).toBe(false)
    expect(canHearRecordings({ ...on, recordingsVisibleTo: 'managers' }, true)).toBe(true)
  })
})
