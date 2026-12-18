import { describe, expect, it } from 'vitest'
import { DEFAULT_STATUSES, LEAD_SETTINGS_SPEC, MAX_FOLLOW_UP_HOURS, MIN_FOLLOW_UP_HOURS, handSelectableStatuses, sanitizeFollowUp, updateStatus, type LeadStatus } from './leadStatuses'

// B3: follow-up rules, deal-driven statuses, final statuses.
const byLabel = (label: string) => DEFAULT_STATUSES.find(status => status.label === label) as LeadStatus
const parse = (statuses: unknown[]) => LEAD_SETTINGS_SPEC.fromRemote({ statuses, groups: ['G'] })
const base = { id: 's1', label: 'S1', group: 'G', color: 'blue', order: 0 }

describe('B3 sanitizeFollowUp', () => {
  it.each(['call', 'task'])('accepts kind %s', kind => {
    expect(sanitizeFollowUp({ kind, dueInHours: 24 })).toEqual({ kind, dueInHours: 24 })
  })

  it('limits are 1 and 720', () => {
    expect([MIN_FOLLOW_UP_HOURS, MAX_FOLLOW_UP_HOURS]).toEqual([1, 720])
  })

  it.each([
    [1, 1], [720, 720], [0.5, 1], [1.4, 1], [24.6, 25], [720.4, 720], ['48', 48],
  ])('dueInHours %s -> %s (rounded, inside limits)', (input, expected) => {
    expect(sanitizeFollowUp({ kind: 'call', dueInHours: input })?.dueInHours).toBe(expected)
  })

  it.each([0, 0.49, -1, 720.5, 721, 1e9, NaN, Infinity, -Infinity, '', 'abc', null, undefined])('dueInHours %s is dropped', value => {
    expect(sanitizeFollowUp({ kind: 'call', dueInHours: value })).toBeUndefined()
  })

  it.each([true, [5], { valueOf: () => 5 }])('non-numeric dueInHours %s is dropped', value => {
    expect(sanitizeFollowUp({ kind: 'task', dueInHours: value })).toBeUndefined()
  })

  it.each(['Call', 'email', '', null, undefined, 1])('kind %s is dropped', kind => {
    expect(sanitizeFollowUp({ kind, dueInHours: 24 })).toBeUndefined()
  })

  it.each([null, undefined, 'call', 24, [], [{ kind: 'call', dueInHours: 24 }]])('non-object %s is dropped', value => {
    expect(sanitizeFollowUp(value)).toBeUndefined()
  })

  it('extra fields are not carried over', () => {
    expect(sanitizeFollowUp({ kind: 'call', dueInHours: 2, note: 'x', assignee: 'y' })).toEqual({ kind: 'call', dueInHours: 2 })
  })
})

describe('B3 parsing stored statuses', () => {
  it('invalid followUp on a stored status is dropped, status kept', () => {
    const doc = parse([{ ...base, followUp: { kind: 'call', dueInHours: 0 } }])
    expect(doc.statuses[0].id).toBe('s1')
    expect(doc.statuses[0]).not.toHaveProperty('followUp')
  })

  it('valid followUp is rounded on load', () => {
    expect(parse([{ ...base, followUp: { kind: 'task', dueInHours: 3.6 } }]).statuses[0].followUp).toEqual({ kind: 'task', dueInHours: 4 })
  })

  it('dealDriven only when strictly true', () => {
    const doc = parse([{ ...base, id: 'a', dealDriven: 'true' }, { ...base, id: 'b', label: 'B', dealDriven: 1 }, { ...base, id: 'c', label: 'C', dealDriven: true }])
    expect(doc.statuses.map(status => status.dealDriven ?? false)).toEqual([false, false, true])
  })

  it('updateStatus drops an invalid followUp and a false dealDriven', () => {
    const doc = parse([{ ...base, followUp: { kind: 'call', dueInHours: 24 }, dealDriven: true }])
    const next = updateStatus(doc, 's1', { followUp: { kind: 'call', dueInHours: 999 }, dealDriven: false })
    expect(next.statuses[0]).not.toHaveProperty('followUp')
    expect(next.statuses[0]).not.toHaveProperty('dealDriven')
  })

  it('updateStatus rounds a fractional followUp', () => {
    const doc = parse([base])
    expect(updateStatus(doc, 's1', { followUp: { kind: 'task', dueInHours: 1.5 } }).statuses[0].followUp).toEqual({ kind: 'task', dueInHours: 2 })
  })
})

describe('B3 defaults', () => {
  it.each(['RNR', 'Not reachable', 'Callback'])('%s has a 24h call follow-up', label => {
    expect(byLabel(label)?.followUp).toEqual({ kind: 'call', dueInHours: 24 })
  })

  it('no other default status has a follow-up', () => {
    expect(DEFAULT_STATUSES.filter(status => status.followUp).map(status => status.label).sort()).toEqual(['Callback', 'Not reachable', 'RNR'])
  })

  it('Negotiation and Sold are dealDriven, nothing else', () => {
    expect(DEFAULT_STATUSES.filter(status => status.dealDriven).map(status => status.label).sort()).toEqual(['Negotiation', 'Sold'])
  })

  it('final statuses are exactly False enquiry, Not interested, Sold, Lost', () => {
    expect(DEFAULT_STATUSES.filter(status => status.isFinal).map(status => status.label).sort()).toEqual(['False enquiry', 'Lost', 'Not interested', 'Sold'])
  })

  it('default follow-ups survive a round trip through the stored format', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote(LEAD_SETTINGS_SPEC.toRemote({ statuses: DEFAULT_STATUSES, groups: ['Pre-sales', 'Sales'], dealStageRules: {} } as never))
    expect(doc.statuses.find(status => status.label === 'RNR')?.followUp).toEqual({ kind: 'call', dueInHours: 24 })
    expect(doc.statuses.filter(status => status.dealDriven).length).toBe(2)
  })
})

describe('B3 handSelectableStatuses', () => {
  it('excludes dealDriven statuses from defaults', () => {
    const labels = handSelectableStatuses(DEFAULT_STATUSES).map(status => status.label)
    expect(labels).not.toContain('Negotiation')
    expect(labels).not.toContain('Sold')
    expect(labels).toContain('Lost')
    expect(labels.length).toBe(DEFAULT_STATUSES.length - 2)
  })

  it('empty list -> empty list', () => {
    expect(handSelectableStatuses([])).toEqual([])
  })

  it('keeps order and does not mutate input', () => {
    const input = [{ ...base, id: 'a' }, { ...base, id: 'b', dealDriven: true }, { ...base, id: 'c' }]
    expect(handSelectableStatuses(input).map(status => status.id)).toEqual(['a', 'c'])
    expect(input.length).toBe(3)
  })
})
