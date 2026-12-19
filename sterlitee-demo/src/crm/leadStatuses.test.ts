import { describe, expect, it } from 'vitest'
import defaults from './leadSettingsDefaults.json'
import { BOOKED_STATUS_ID, DEFAULT_STATUSES, DEFAULT_STATUS_ID, LEAD_SETTINGS_SPEC, assignTemplateTriggers, buildGroups, isBookedValue, handSelectableStatuses, resolveStatus, updateStageRule, updateStatus } from './leadStatuses'
import { DEFAULT_TEMPLATES } from './templates'

const EXPECTED = [
  ['pre-fresh', 'Fresh', 'Pre-sales'],
  ['pre-rnr', 'RNR', 'Pre-sales'],
  ['pre-not-reachable', 'Not reachable', 'Pre-sales'],
  ['pre-callback', 'Callback', 'Pre-sales'],
  ['pre-interested', 'Interested', 'Pre-sales'],
  ['pre-false-enquiry', 'False enquiry', 'Pre-sales'],
  ['pre-not-interested', 'Not interested', 'Pre-sales'],
  ['sm-sv-scheduled', 'Site visit scheduled', 'Sales'],
  ['sm-fresh-visit-done', 'Fresh visit done', 'Sales'],
  ['sm-revisit-scheduled', 'Revisit scheduled', 'Sales'],
  ['sm-revisit-done', 'Revisit done', 'Sales'],
  ['sm-negotiation', 'Negotiation', 'Sales'],
  ['sm-sold', 'Sold', 'Sales'],
  ['sm-lost', 'Lost', 'Sales'],
]

const LEGACY: Array<[string, string]> = [
  ['New', 'pre-fresh'],
  ['Contacted', 'pre-callback'],
  ['Site Visit Scheduled', 'sm-sv-scheduled'],
  ['Site Visit Done', 'sm-fresh-visit-done'],
  ['Negotiation', 'sm-negotiation'],
  ['Booked', 'sm-sold'],
  ['Lost', 'sm-lost'],
  ['pre-lost', 'pre-not-interested'],
  ['pre-junk', 'pre-false-enquiry'],
  ['pre-gmeet-fixed', 'sm-sv-scheduled'],
  ['pre-sv-scheduled', 'sm-sv-scheduled'],
  ['sm-svdnb', 'sm-fresh-visit-done'],
  ['sm-rvdnb', 'sm-revisit-done'],
  ['sm-booking-fo', 'sm-negotiation'],
  ['sm-booked', 'sm-sold'],
]

describe('default lead statuses (A5)', () => {
  it('has exactly 14 statuses with the planned ids, labels and groups in order', () => {
    expect(DEFAULT_STATUSES.map(status => [status.id, status.label, status.group])).toEqual(EXPECTED)
  })

  it('has exactly the two groups Pre-sales then Sales', () => {
    expect(defaults.groups).toEqual(['Pre-sales', 'Sales'])
    expect(buildGroups(LEAD_SETTINGS_SPEC.empty).map(group => [group.name, group.statuses.length])).toEqual([['Pre-sales', 7], ['Sales', 7]])
  })

  it('has unique status ids', () => {
    const ids = DEFAULT_STATUSES.map(status => status.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('marks only False enquiry, Not interested, Sold and Lost as final', () => {
    expect(DEFAULT_STATUSES.filter(status => status.isFinal).map(status => status.id)).toEqual(['pre-false-enquiry', 'pre-not-interested', 'sm-sold', 'sm-lost'])
  })

  it('keeps requiresRecording and autoTemplateId on Interested', () => {
    const interested = DEFAULT_STATUSES.find(status => status.id === 'pre-interested')
    expect(interested?.requiresRecording).toBe(true)
    expect(interested?.autoTemplateId).toBeTruthy()
  })

  it('references only template ids that exist in templates.ts', () => {
    const templateIds = new Set(DEFAULT_TEMPLATES.map(template => template.id))
    const referenced = [
      ...defaults.statuses.map(status => (status as { autoTemplateId?: string }).autoTemplateId),
      ...Object.values(defaults.dealStageRules).map(rule => (rule as { autoTemplateId?: string }).autoTemplateId),
    ].filter((id): id is string => Boolean(id))
    expect(referenced.length).toBeGreaterThan(0)
    for (const id of referenced) expect(templateIds.has(id), id).toBe(true)
  })

  it('uses pre-fresh as default and sm-sold as booked', () => {
    expect(DEFAULT_STATUS_ID).toBe('pre-fresh')
    expect(BOOKED_STATUS_ID).toBe('sm-sold')
    expect(isBookedValue('Booked')).toBe(true)
    expect(isBookedValue('sm-sold')).toBe(true)
    expect(isBookedValue('sm-booked')).toBe(false)
  })
})

describe('resolveStatus (A5)', () => {
  it.each(LEGACY)('maps legacy %s to %s', (legacy, id) => {
    const resolved = resolveStatus(legacy, DEFAULT_STATUSES)
    expect(resolved.id).toBe(id)
    expect(resolved.status?.id).toBe(id)
  })

  it('resolves every current id to itself', () => {
    for (const status of DEFAULT_STATUSES) expect(resolveStatus(status.id, DEFAULT_STATUSES).status).toBe(status)
  })

  // Unknown values are kept as-is with no status, so the UI shows "Unknown status" rather than silently Fresh.
  it('keeps unknown values unresolved instead of defaulting', () => {
    expect(resolveStatus('Totally made up', DEFAULT_STATUSES)).toEqual({ id: 'Totally made up', status: null })
    expect(resolveStatus('booked', DEFAULT_STATUSES)).toEqual({ id: 'booked', status: null })
  })

  it.each([[undefined], [null], [42], [''], [{}]])('treats non-string/empty %j as empty unresolved', value => {
    expect(resolveStatus(value, DEFAULT_STATUSES)).toEqual({ id: '', status: null })
  })

  it('does not map a legacy value when its target status was deleted', () => {
    const withoutSold = DEFAULT_STATUSES.filter(status => status.id !== 'sm-sold')
    expect(resolveStatus('Booked', withoutSold)).toEqual({ id: 'Booked', status: null })
  })

  it('prefers a direct id match over the legacy table', () => {
    const custom = [...DEFAULT_STATUSES, { id: 'Booked', label: 'Old booked', group: 'Sales', color: 'gray', order: 99 }]
    expect(resolveStatus('Booked', custom).id).toBe('Booked')
  })
})

describe('LEAD_SETTINGS_SPEC.fromRemote (A5)', () => {
  it.each([[null], [undefined], ['x'], [{}], [{ statuses: 'nope' }], [{ statuses: [] }]])('falls back to defaults for %j', raw => {
    expect(LEAD_SETTINGS_SPEC.fromRemote(raw).statuses).toEqual(DEFAULT_STATUSES)
  })

  it('round-trips the defaults unchanged', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote(LEAD_SETTINGS_SPEC.toRemote(LEAD_SETTINGS_SPEC.empty))
    expect(doc.statuses).toEqual(DEFAULT_STATUSES)
    expect(doc.groups).toEqual(['Pre-sales', 'Sales'])
  })

  it('drops duplicate ids and entries missing id/label/group', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({
      groups: ['Sales'],
      statuses: [
        { id: 'a', label: 'A', group: 'Sales' },
        { id: 'a', label: 'A again', group: 'Sales' },
        { id: '', label: 'No id', group: 'Sales' },
        { id: 'b', label: '', group: 'Sales' },
        { id: 'c', label: 'C', group: '  ' },
      ],
    })
    expect(doc.statuses.map(status => status.id)).toEqual(['a'])
  })
})

describe('deal stage rules with admin-added stages (T15)', () => {
  const load = (dealStageRules: unknown) => LEAD_SETTINGS_SPEC.fromRemote({ statuses: DEFAULT_STATUSES, groups: ['Pre-sales', 'Sales'], dealStageRules }).dealStageRules

  it('a rule on a custom stage id survives load, after the built-in stages', () => {
    const rules = load({ 'c-blocking': { autoTemplateId: 'tpl-1' }, Agreement: { requiresRecording: true } })
    expect(rules).toEqual({ Agreement: { requiresRecording: true }, 'c-blocking': { autoTemplateId: 'tpl-1' } })
    expect(Object.keys(rules)).toEqual(['Agreement', 'c-blocking'])
  })

  it('rules on unknown non-custom stages or malformed custom ids are dropped', () => {
    expect(load({ Booked: { requiresRecording: true }, 'c-ab': { requiresRecording: true }, 'C-BIG1': { requiresRecording: true } })).toEqual({})
  })

  it('an empty rule on a custom stage is not stored', () => {
    expect(load({ 'c-blocking': { requiresRecording: false } })).toEqual({})
  })

  it('updateStageRule accepts a custom stage and refuses an unknown one', () => {
    const doc = LEAD_SETTINGS_SPEC.empty
    expect(updateStageRule(doc, 'c-blocking', { requiresRecording: true }).dealStageRules['c-blocking']).toEqual({ requiresRecording: true })
    expect(updateStageRule(doc, 'Booked', { requiresRecording: true })).toBe(doc)
  })

  it('assignTemplateTriggers claims a custom stage and releases it again', () => {
    const doc = LEAD_SETTINGS_SPEC.empty
    const claimed = assignTemplateTriggers(doc, 'tpl-1', [], ['c-blocking'])
    expect(claimed.dealStageRules['c-blocking']).toEqual({ autoTemplateId: 'tpl-1' })
    const released = assignTemplateTriggers(claimed, 'tpl-1', [], [])
    expect(released.dealStageRules['c-blocking']).toBeUndefined()
  })

  it('a custom stage already claimed by another template is not taken over', () => {
    const doc = assignTemplateTriggers(LEAD_SETTINGS_SPEC.empty, 'tpl-1', [], ['c-blocking'])
    expect(assignTemplateTriggers(doc, 'tpl-2', [], ['c-blocking']).dealStageRules['c-blocking']).toEqual({ autoTemplateId: 'tpl-1' })
  })
})

describe('status follow-up and deal-driven (B3)', () => {
  const parse = (statuses: unknown[]) => LEAD_SETTINGS_SPEC.fromRemote({ statuses, groups: ['G'] })
  const base = { label: 'A', group: 'G', color: 'blue', order: 0 }
  const byId = (id: string) => DEFAULT_STATUSES.find(status => status.id === id)

  it('ships the default follow-ups, deal-driven and final flags', () => {
    for (const id of ['pre-rnr', 'pre-not-reachable', 'pre-callback']) expect(byId(id)?.followUp).toEqual({ kind: 'call', dueInHours: 24 })
    expect(DEFAULT_STATUSES.filter(status => status.dealDriven).map(status => status.id)).toEqual(['sm-sold'])
    expect(DEFAULT_STATUSES.filter(status => status.isFinal).map(status => status.label)).toEqual(['False enquiry', 'Not interested', 'Sold', 'Lost'])
  })

  it('hand-selectable statuses exclude deal-driven ones', () => {
    const ids = handSelectableStatuses(DEFAULT_STATUSES).map(status => status.id)
    expect(ids).toContain('sm-negotiation')
    expect(ids).not.toContain('sm-sold')
    expect(ids).toContain('sm-lost')
  })

  it('sanitises followUp and dealDriven', () => {
    const doc = parse([
      { id: 'a', ...base, followUp: { kind: 'task', dueInHours: 48.4 }, dealDriven: true },
      { id: 'b', ...base, label: 'B', followUp: { kind: 'visit', dueInHours: 5 } },
      { id: 'c', ...base, label: 'C', followUp: { kind: 'call', dueInHours: 0 }, dealDriven: 'yes' },
      { id: 'd', ...base, label: 'D', followUp: { kind: 'call', dueInHours: 721 } },
    ])
    const get = (id: string) => doc.statuses.find(status => status.id === id)
    expect(get('a')).toMatchObject({ followUp: { kind: 'task', dueInHours: 48 }, dealDriven: true })
    for (const id of ['b', 'c', 'd']) expect(get(id)).not.toHaveProperty('followUp')
    expect(get('c')).not.toHaveProperty('dealDriven')
  })

  it('updateStatus sets and clears followUp and dealDriven', () => {
    let doc = updateStatus(LEAD_SETTINGS_SPEC.fromRemote(null), 'pre-fresh', { followUp: { kind: 'task', dueInHours: 720 }, dealDriven: true })
    expect(doc.statuses.find(status => status.id === 'pre-fresh')).toMatchObject({ followUp: { kind: 'task', dueInHours: 720 }, dealDriven: true })
    doc = updateStatus(doc, 'pre-fresh', { followUp: { kind: 'task', dueInHours: 9999 }, dealDriven: false })
    expect(doc.statuses.find(status => status.id === 'pre-fresh')).not.toHaveProperty('followUp')
    expect(doc.statuses.find(status => status.id === 'pre-fresh')).not.toHaveProperty('dealDriven')
  })
})

describe('schedulesVisit flag', () => {
  it('is on for Site visit scheduled by default and round-trips through sanitize and update', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote(null)
    expect(doc.statuses.filter(status => status.schedulesVisit).map(status => status.id)).toEqual(['sm-sv-scheduled'])
    const off = updateStatus(doc, 'sm-sv-scheduled', { schedulesVisit: false })
    expect(off.statuses.find(status => status.id === 'sm-sv-scheduled')).not.toHaveProperty('schedulesVisit')
    const on = updateStatus(off, 'pre-fresh', { schedulesVisit: true })
    expect(LEAD_SETTINGS_SPEC.fromRemote(on).statuses.find(status => status.id === 'pre-fresh')?.schedulesVisit).toBe(true)
  })
})

describe('loss, reactivation and forecast flags (OA2)', () => {
  it('keeps the flags, drops the false ones and bounds probability and booking month', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ statuses: [{ id: 'a', label: 'A', group: 'G', needsLossReason: true, reactivatable: true, probability: 40.4, bookInMonths: 2 }, { id: 'b', label: 'B', group: 'G', needsLossReason: false, probability: 140, bookInMonths: 3 }], groups: ['G'] })
    expect(doc.statuses[0]).toMatchObject({ needsLossReason: true, reactivatable: true, probability: 40, bookInMonths: 2 })
    expect(doc.statuses[1]).not.toHaveProperty('needsLossReason')
    expect(doc.statuses[1]).not.toHaveProperty('probability')
    expect(doc.statuses[1]).not.toHaveProperty('bookInMonths')
  })

  it('updateStatus clears a flag or probability the admin unsets', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ statuses: [{ id: 'a', label: 'A', group: 'G', needsLossReason: true, probability: 30 }], groups: ['G'] })
    const next = updateStatus(doc, 'a', { needsLossReason: false, probability: undefined })
    expect(next.statuses[0]).not.toHaveProperty('needsLossReason')
    expect(next.statuses[0]).not.toHaveProperty('probability')
  })
})
