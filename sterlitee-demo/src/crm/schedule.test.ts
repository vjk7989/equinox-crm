import { describe, expect, it } from 'vitest'
import { fmtDT } from '../data/util'
import { DEFAULT_MINUTES, MAX_MINUTES, MIN_MINUTES, buildScheduledRow, hasOpenVisit, kindLabel, kindMinutes, scheduleNote, type ScheduleInput, type ScheduleKind } from './schedule'
import { DEFAULT_SCHEDULING, sanitizeScheduling } from '../../functions/src/crm/schedulingLib'

const NOW = 1_765_000_000_000
const START = '2026-12-18T05:30:00.000Z'
const input = (extra: Partial<ScheduleInput> = {}): ScheduleInput => ({ kind: 'call', leadId: 'L1', leadName: 'Asha Rao', project: 'Sterlitee Regal Park', start: START, minutes: 30, exec: 'Ravi', notes: '', ...extra })
const ok = (value: ReturnType<typeof buildScheduledRow>) => {
  if ('error' in value) throw new Error(value.error)
  return value
}

describe('buildScheduledRow: site visits (T12.6)', () => {
  it('builds a visits row V-<now> with when=start, status Scheduled and pending sync', () => {
    expect(buildScheduledRow(input({ kind: 'site_visit', minutes: 60, exec: ' Ravi ' }), NOW)).toEqual({
      table: 'visits',
      row: { id: `V-${NOW}`, when: START, end: '2026-12-18T06:30:00.000Z', lead: 'Asha Rao', leadId: 'L1', project: 'Sterlitee Regal Park', exec: 'Ravi', status: 'Scheduled', feedback: '', calSync: '' },
    })
  })

  it('requires a project', () => {
    expect(buildScheduledRow(input({ kind: 'site_visit', project: '  ' }), NOW)).toEqual({ error: 'Choose a project' })
  })

  it('requires a lead', () => {
    expect(buildScheduledRow(input({ kind: 'site_visit', leadName: ' ', leadId: '' }), NOW)).toEqual({ error: 'A site visit needs a lead' })
  })
})

describe('buildScheduledRow: calls, meetings and tasks (T12.6)', () => {
  it.each([['call', 'Call: Asha Rao'], ['meeting', 'Meeting: Asha Rao'], ['task', 'Task: Asha Rao']] as const)('%s → tasks row T-<now> titled %j, status Open', (kind, title) => {
    expect(buildScheduledRow(input({ kind, notes: '  Bring brochure ' }), NOW)).toEqual({
      table: 'tasks',
      row: { id: `T-${NOW}`, title, kind, lead: 'Asha Rao', leadId: 'L1', exec: 'Ravi', start: START, end: '2026-12-18T06:00:00.000Z', status: 'Open', notes: 'Bring brochure', calSync: '' },
    })
  })

  it.each([['call', 'Call'], ['meeting', 'Meeting'], ['task', 'Task']] as const)('%s without a lead gets the plain label %j', (kind, title) => {
    const { row } = ok(buildScheduledRow(input({ kind, leadName: '  ', leadId: '' }), NOW))
    expect(row).toMatchObject({ title, lead: '', leadId: '' })
  })

  it('normalises the start to ISO and uses Date.now by default', () => {
    const before = Date.now()
    const { row } = ok(buildScheduledRow(input({ start: '2026-12-18T11:00:00+05:30' })))
    expect(row.start).toBe(START)
    expect(Number(String(row.id).slice(2))).toBeGreaterThanOrEqual(before)
  })
})

describe('buildScheduledRow: validation (T12.6)', () => {
  it.each(['', 'not a date', '2026-13-45T10:00'])('rejects start %j', start => {
    expect(buildScheduledRow(input({ start }), NOW)).toEqual({ error: 'Choose a date and time' })
  })

  it.each(['', '   '])('rejects a missing exec %j', exec => {
    expect(buildScheduledRow(input({ exec }), NOW)).toEqual({ error: 'Choose who this is for' })
  })

  it('accepts 5 and 480 minutes and rejects 4, 481, fractions and NaN', () => {
    expect([MIN_MINUTES, MAX_MINUTES]).toEqual([5, 480])
    for (const minutes of [5, 480]) expect('error' in buildScheduledRow(input({ minutes }), NOW), String(minutes)).toBe(false)
    for (const minutes of [4, 481, 0, -30, 30.5, Number.NaN]) expect(buildScheduledRow(input({ minutes }), NOW), String(minutes)).toEqual({ error: 'Duration must be 5 to 480 minutes' })
  })

  it('checks the start before the exec and the duration', () => {
    expect(buildScheduledRow(input({ start: 'x', exec: '', minutes: 1 }), NOW)).toEqual({ error: 'Choose a date and time' })
  })

  it('end is start plus minutes, across midnight', () => {
    const { row } = ok(buildScheduledRow(input({ start: '2026-12-18T23:50:00.000Z', minutes: 480 }), NOW))
    expect(row.end).toBe('2026-12-19T07:50:00.000Z')
  })

  it('default durations are within the allowed range', () => {
    for (const kind of Object.keys(DEFAULT_MINUTES) as ScheduleKind[]) {
      expect(DEFAULT_MINUTES[kind]).toBeGreaterThanOrEqual(MIN_MINUTES)
      expect(DEFAULT_MINUTES[kind]).toBeLessThanOrEqual(MAX_MINUTES)
    }
  })
})

describe('scheduleNote (T12.6)', () => {
  it('describes the kind, assignee, time and duration, with trimmed notes', () => {
    expect(scheduleNote(input({ kind: 'site_visit', minutes: 60, notes: '  Bring family ' }))).toBe(`Scheduled site visit for Ravi on ${fmtDT(START)} (60 min): Bring family`)
  })

  it('omits the notes part when notes are blank', () => {
    expect(scheduleNote(input({ kind: 'meeting', notes: '   ' }))).toBe(`Scheduled meeting for Ravi on ${fmtDT(START)} (30 min)`)
  })
})

describe('schedule with admin scheduling settings (T15)', () => {
  const custom = sanitizeScheduling({ minMinutes: 10, maxMinutes: 120, kinds: { call: { label: 'Phone call', defaultMinutes: 20 }, meeting: { label: 'Client meeting' } } })

  it('defaults are unchanged: 5..480, Call/Site visit/Meeting/Task, 15/60/30/15', () => {
    expect([MIN_MINUTES, MAX_MINUTES]).toEqual([5, 480])
    expect(DEFAULT_MINUTES).toEqual({ call: 15, site_visit: 60, meeting: 30, task: 15 })
    expect((['call', 'site_visit', 'meeting', 'task'] as ScheduleKind[]).map(kind => kindLabel(kind))).toEqual(['Call', 'Site visit', 'Meeting', 'Task'])
    expect(buildScheduledRow(input({ minutes: 5 }), NOW)).not.toHaveProperty('error')
    expect(buildScheduledRow(input({ minutes: 480 }), NOW, DEFAULT_SCHEDULING)).not.toHaveProperty('error')
  })

  it('custom min/max bound the duration on both sides, with the error naming them', () => {
    expect(buildScheduledRow(input({ minutes: 9 }), NOW, custom)).toEqual({ error: 'Duration must be 10 to 120 minutes' })
    expect(buildScheduledRow(input({ minutes: 121 }), NOW, custom)).toEqual({ error: 'Duration must be 10 to 120 minutes' })
    expect(ok(buildScheduledRow(input({ minutes: 10 }), NOW, custom)).row.end).toBe('2026-12-18T05:40:00.000Z')
    expect(buildScheduledRow(input({ minutes: 120 }), NOW, custom)).not.toHaveProperty('error')
  })

  it('custom labels name the task and the timeline note', () => {
    expect(ok(buildScheduledRow(input({ kind: 'call' }), NOW, custom)).row.title).toBe('Phone call: Asha Rao')
    expect(ok(buildScheduledRow(input({ kind: 'meeting', leadName: '' }), NOW, custom)).row.title).toBe('Client meeting')
    expect(scheduleNote(input({ kind: 'call' }), custom)).toBe(`Scheduled phone call for Ravi on ${fmtDT(START)} (30 min)`)
  })

  it('the kind id stored on the row stays the built-in id', () => {
    expect(ok(buildScheduledRow(input({ kind: 'call' }), NOW, custom)).row.kind).toBe('call')
  })

  it('kindMinutes follows the settings', () => {
    expect(kindMinutes('call', custom)).toBe(20)
    expect(kindMinutes('site_visit', custom)).toBe(60)
    expect(kindMinutes('call')).toBe(15)
  })

  it('site visits keep their status Scheduled and table regardless of labels', () => {
    const result = ok(buildScheduledRow(input({ kind: 'site_visit', minutes: 60 }), NOW, sanitizeScheduling({ kinds: { site_visit: { label: 'Villa tour' } } })))
    expect(result.table).toBe('visits')
    expect(result.row.status).toBe('Scheduled')
  })
})

describe('hasOpenVisit', () => {
  const lead = { id: 'L-1', name: 'Asha' }
  it('is true for a Scheduled or Rescheduled visit of the lead, by id or legacy name', () => {
    expect(hasOpenVisit(lead, [{ leadId: 'L-1', status: 'Scheduled' }])).toBe(true)
    expect(hasOpenVisit(lead, [{ lead: 'Asha', status: 'Rescheduled' }])).toBe(true)
  })
  it('is false for done, other leads or none', () => {
    expect(hasOpenVisit(lead, [{ leadId: 'L-1', status: 'Completed' }, { leadId: 'L-2', status: 'Scheduled' }])).toBe(false)
    expect(hasOpenVisit(lead, [])).toBe(false)
  })
})
