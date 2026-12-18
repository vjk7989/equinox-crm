import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({}))
vi.mock('../firebase', () => ({ db: {} }))

const { CALL_START_DEBOUNCE_MS, QUICK_CALL_OUTCOMES, isRepeatCallStart, quickCallEntry } = await import('./leadActivities')

// A11 edge cases: quick call entry and the 5 s call-start debounce.
describe('quickCallEntry', () => {
  it.each(QUICK_CALL_OUTCOMES.map(outcome => [outcome]))('%s with no note is just the summary', outcome => {
    expect(quickCallEntry(outcome, '')).toEqual({ body: `Call: ${outcome}`, meta: { outcome, notes: '' } })
  })
  it('outcomes are exactly the four agreed ones', () => {
    expect([...QUICK_CALL_OUTCOMES]).toEqual(['Connected', 'No answer', 'Busy', 'Wrong number'])
  })
  it('a whitespace-only note counts as no note', () => {
    expect(quickCallEntry('Busy', '  \n\t ')).toEqual({ body: 'Call: Busy', meta: { outcome: 'Busy', notes: '' } })
  })
  it('a note is trimmed and goes on its own line', () => {
    expect(quickCallEntry('Connected', '  wants 4BHK  ')).toEqual({ body: 'Call: Connected\nwants 4BHK', meta: { outcome: 'Connected', notes: 'wants 4BHK' } })
  })
  it('notes are capped at 1000 characters (999/1000/1001)', () => {
    expect(quickCallEntry('Connected', 'a'.repeat(999)).meta.notes).toHaveLength(999)
    expect(quickCallEntry('Connected', 'a'.repeat(1000)).meta.notes).toHaveLength(1000)
    expect(quickCallEntry('Connected', 'a'.repeat(1001)).meta.notes).toHaveLength(1000)
  })
  it('an inner multi-line note keeps its line breaks', () => {
    expect(quickCallEntry('No answer', 'line1\nline2').body).toBe('Call: No answer\nline1\nline2')
  })
})

describe('isRepeatCallStart', () => {
  const t = 1_800_000_000_000
  it('debounce window is 5 seconds', () => expect(CALL_START_DEBOUNCE_MS).toBe(5000))
  it('first ever tap (lastAt 0) is not a repeat', () => expect(isRepeatCallStart(0, t)).toBe(false))
  it('boundaries: 4999 ms is a repeat, 5000 and 5001 ms are new calls', () => {
    expect(isRepeatCallStart(t, t + 4999)).toBe(true)
    expect(isRepeatCallStart(t, t + 5000)).toBe(false)
    expect(isRepeatCallStart(t, t + 5001)).toBe(false)
  })
  it('same instant is a repeat', () => expect(isRepeatCallStart(t, t)).toBe(true))
})

describe('tel tap wiring (source)', () => {
  const workspace = readFileSync(new URL('../crm/RecordWorkspace.tsx', import.meta.url), 'utf8')
  it('starts from 0 and only moves lastStart when a call start is logged (window measured from the first tap)', () => {
    expect(workspace).toMatch(/const lastStart = useRef\(0\)/)
    expect(workspace).toMatch(/if \(!isRepeatCallStart\(lastStart\.current, now\)\) \{ lastStart\.current = now; void ctl\.log\('call'/)
  })
})
