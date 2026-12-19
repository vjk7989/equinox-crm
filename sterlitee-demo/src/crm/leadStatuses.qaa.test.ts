import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import defaults from './leadSettingsDefaults.json'
import { DEFAULT_STATUSES, LEAD_SETTINGS_SPEC, handSelectableStatuses, updateStatus } from './leadStatuses'

// QA-05 schedulesVisit flag and QA-06 deal-driven statuses at the settings layer.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const flagged = (doc: { statuses: { id: string; schedulesVisit?: boolean }[] }) => doc.statuses.filter(s => s.schedulesVisit).map(s => s.id)

describe('QA-05 schedulesVisit defaults', () => {
  it('defaults JSON flags only "Site visit scheduled"', () => {
    expect(defaults.statuses.filter((s: { schedulesVisit?: boolean }) => s.schedulesVisit).map((s: { label: string }) => s.label)).toEqual(['Site visit scheduled'])
  })
  it('DEFAULT_STATUSES carries the flag', () => expect(flagged({ statuses: DEFAULT_STATUSES })).toEqual(['sm-sv-scheduled']))
  it('empty / non-object remote falls back to defaults with the flag', () => {
    for (const raw of [null, undefined, {}, { statuses: [] }, { statuses: 'x' }, 42]) expect(flagged(LEAD_SETTINGS_SPEC.fromRemote(raw))).toEqual(['sm-sv-scheduled'])
  })
})

describe('QA-05 schedulesVisit sanitizing', () => {
  const base = { groups: ['Sales'], statuses: [{ id: 'sm-sv-scheduled', label: 'Site visit scheduled', group: 'Sales', color: 'blue', order: 0 }, { id: 'x', label: 'X', group: 'Sales', color: 'blue', order: 1 }] }

  it.each<[unknown]>([['true'], [1], ['yes'], [{}]])('non-boolean %s is not treated as on', value => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ ...base, statuses: [{ ...base.statuses[1], schedulesVisit: value }] })
    expect(doc.statuses[0]).not.toHaveProperty('schedulesVisit')
  })

  it('explicit false is dropped (no key stored)', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ ...base, statuses: [{ ...base.statuses[1], schedulesVisit: false }] })
    expect(doc.statuses[0]).not.toHaveProperty('schedulesVisit')
  })

  it('several statuses may be flagged at once', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ ...base, statuses: base.statuses.map(s => ({ ...s, schedulesVisit: true })) })
    expect(flagged(doc).sort()).toEqual(['sm-sv-scheduled', 'x'])
  })

  // An absent key means "off" so admin can turn it off; the live doc gets the flag in a data step.
  it('stored settings saved before the flag existed have no flagged status', () => {
    expect(flagged(LEAD_SETTINGS_SPEC.fromRemote(base))).toEqual([])
  })

  it('toRemote -> fromRemote round-trips the flag', () => {
    const on = updateStatus(LEAD_SETTINGS_SPEC.fromRemote(null), 'pre-callback', { schedulesVisit: true })
    expect(flagged(LEAD_SETTINGS_SPEC.fromRemote(LEAD_SETTINGS_SPEC.toRemote(on))).sort()).toEqual(['pre-callback', 'sm-sv-scheduled'])
  })

  it('turning the flag off removes the key', () => {
    const off = updateStatus(LEAD_SETTINGS_SPEC.fromRemote(null), 'sm-sv-scheduled', { schedulesVisit: false })
    expect(flagged(off)).toEqual([])
  })
})

describe('QA-05 admin toggle on the Lead statuses page', () => {
  const page = read('../pages/LeadStatuses.tsx')
  it('has a checkbox bound to schedulesVisit and disabled for non-editors', () => {
    expect(page).toMatch(/disabled=\{!canEdit\} checked=\{Boolean\(status\.schedulesVisit\)\} onChange=\{event => change\(\{ schedulesVisit: event\.target\.checked \}\)\}/)
  })
})

describe('QA-06 handSelectableStatuses', () => {
  it('drops deal-driven statuses only', () => {
    const ids = handSelectableStatuses(DEFAULT_STATUSES).map(s => s.id)
    expect(ids).not.toContain('sm-sold')
    expect(ids).toContain('sm-sv-scheduled')
    expect(ids).toHaveLength(DEFAULT_STATUSES.length - DEFAULT_STATUSES.filter(s => s.dealDriven).length)
  })
  it('empty list gives empty list', () => expect(handSelectableStatuses([])).toEqual([]))
  it('non-boolean dealDriven from storage does not lock a status', () => {
    const doc = LEAD_SETTINGS_SPEC.fromRemote({ groups: ['G'], statuses: [{ id: 'a', label: 'A', group: 'G', color: 'red', order: 0, dealDriven: 'true' }] })
    expect(handSelectableStatuses(doc.statuses).map(s => s.id)).toEqual(['a'])
  })
})
