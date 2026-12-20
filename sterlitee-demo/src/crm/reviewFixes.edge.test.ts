import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sanitizeLists } from '../../functions/src/crm/listsLib'
import { isFinalLeadFor } from '../../functions/src/crm/finalStatuses'
import { DEFAULT_DASHBOARD, computeKpis } from '../../functions/src/crm/summaryLib'
import { syncLabel } from '../pages/Tasks'
import { bulkStatusOptions } from './bulkActions'
import { sanitizeLeadViews } from './crmSettings'
import { buildForecast } from './forecast'
import { DEFAULT_FORMS, missingVisitFields, sanitizeForms } from './formSettings'
import { DEFAULT_STATUSES, resolveStatus, updateStatus, type LeadStatus } from './leadStatuses'
import { buildLossReport, withoutReasonCount, type LossPeriod } from './lossReport'

// Edge cases for the review-reply dashboard fixes RR-E2 (parity), RR-E3, RR-E4, RR-E5 and RR-E6.
type Row = Record<string, any>
const DAY_MS = 86_400_000
const NOW = Date.parse('2026-12-20T06:30:00.000Z')
const LISTS = sanitizeLists(undefined)
const ago = (days: number, extraMs = 0) => new Date(NOW - days * DAY_MS - extraMs).toISOString()
const source = (relative: string) => readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

describe('RR-E2 parity: server summary vs client dashboard isFinalLead', () => {
  // summary.ts builds its predicate from the raw lead_settings doc by exact id; App.tsx uses resolveStatus (legacy ids, defaults).
  const serverPredicate = (stored: unknown) => isFinalLeadFor(stored)
  const clientPredicate = (statuses: LeadStatus[]) => (lead: Row) => resolveStatus(lead.status, statuses).status?.isFinal === true
  const enquiry = (leads: Row[], isFinal: (lead: Row) => boolean) =>
    computeKpis({ leads }, LISTS, DEFAULT_DASHBOARD, new Date(NOW), 'Asia/Kolkata', isFinal).stageCounts.find(stage => stage.id === 'Enquiry')?.count
  const stored = { doc: { statuses: DEFAULT_STATUSES } }

  it('current status ids give the same Enquiry count on both sides', () => {
    const leads = [{ id: 'A', status: 'pre-fresh' }, { id: 'B', status: 'sm-lost' }, { id: 'C', status: 'pre-not-interested' }, { id: 'D', status: 'sm-sold' }, { id: 'E', status: 'pre-false-enquiry' }, { id: 'F', status: 'unknown-x' }]
    expect(enquiry(leads, serverPredicate(stored))).toBe(enquiry(leads, clientPredicate(DEFAULT_STATUSES)))
    expect(enquiry(leads, serverPredicate(stored))).toBe(2)
  })

  it('a lead on a legacy status id (Lost, Booked, pre-junk) is final on both sides', () => {
    const leads = [{ id: 'A', status: 'Lost' }, { id: 'B', status: 'Booked' }, { id: 'C', status: 'pre-junk' }, { id: 'D', status: 'pre-fresh' }]
    expect(enquiry(leads, serverPredicate(stored))).toBe(enquiry(leads, clientPredicate(DEFAULT_STATUSES)))
  })

  it('with no lead_settings doc the server still treats the default final statuses as final', () => {
    const leads = [{ id: 'A', status: 'sm-lost' }, { id: 'B', status: 'pre-fresh' }]
    expect(enquiry(leads, serverPredicate(undefined))).toBe(enquiry(leads, clientPredicate(DEFAULT_STATUSES)))
  })
})

describe('RR-E3 Lost widget edges', () => {
  const lostStatus = 'sm-lost'
  const report = (leads: Row[], period: LossPeriod) => buildLossReport({ leads, statuses: DEFAULT_STATUSES, lists: LISTS, period, now: NOW })

  it('a lost lead with no lostAt shows under All time as "No reason recorded" and not in 90 days', () => {
    const leads = [{ id: 'L1', status: lostStatus }]
    const all = report(leads, 'all')
    expect(all.total).toBe(1)
    expect(all.reasons).toEqual([{ key: 'none', label: 'No reason recorded', count: 1 }])
    expect(withoutReasonCount(all)).toBe(1)
    expect(report(leads, 90).total).toBe(0)
  })

  it('lostAt exactly 90 days ago is inside the 90-day period; 1 ms older is outside', () => {
    expect(report([{ id: 'L1', status: lostStatus, lostAt: ago(90) }], 90).total).toBe(1)
    expect(report([{ id: 'L1', status: lostStatus, lostAt: ago(90, 1) }], 90).total).toBe(0)
  })

  it('lostAt in the future is left out of a period but kept in All time', () => {
    const leads = [{ id: 'L1', status: lostStatus, lostAt: new Date(NOW + DAY_MS).toISOString() }]
    expect(report(leads, 30).total).toBe(0)
    expect(report(leads, 'all').total).toBe(1)
  })

  it('an unparseable lostAt is left out of a period but kept in All time', () => {
    const leads = [{ id: 'L1', status: lostStatus, lostAt: 'yesterday' }]
    expect(report(leads, 365).total).toBe(0)
    expect(report(leads, 'all').total).toBe(1)
  })

  it('without-reason count: a mix of reasons and blanks', () => {
    const leads = [
      { id: 'A', status: lostStatus, lossReason: 'budget' },
      { id: 'B', status: lostStatus, lossReason: '' },
      { id: 'C', status: lostStatus },
      { id: 'D', status: 'pre-not-interested', lossReason: null },
      { id: 'E', status: 'pre-fresh', lossReason: 'budget' },
      { id: 'F', status: lostStatus, archived: true },
    ]
    const result = report(leads, 'all')
    expect(result.total).toBe(4)
    expect(withoutReasonCount(result)).toBe(3)
    expect(result.total - withoutReasonCount(result)).toBe(1)
  })

  it('no lost leads gives total 0 and without-reason 0 (empty state only then)', () => {
    const result = report([], 'all')
    expect(result.total).toBe(0)
    expect(withoutReasonCount(result)).toBe(0)
  })

  it('a reason of whitespace only counts as no reason recorded', () => {
    const result = report([{ id: 'A', status: lostStatus, lossReason: '   ' }], 'all')
    expect(withoutReasonCount(result)).toBe(1)
  })

  it('a legacy "Lost" status id still counts as lost', () => {
    expect(report([{ id: 'A', status: 'Lost' }], 'all').total).toBe(1)
  })

  it('DashboardReports shows "with reason / without" and the empty state only at 0', () => {
    const text = source('./DashboardReports.tsx')
    // Wording now reads "54 lost · with reason 0 · without 54" (separators changed from "/" to dots).
    expect(text).toContain('report.total > 0 && <span className="muted"> · with reason {report.total - withoutReasonCount(report)} · without {withoutReasonCount(report)}')
    expect(text).toContain('report.total === 0 ? <p className="muted">No lost leads in this period.</p>')
    expect(text).not.toContain('with a recorded reason')
  })
})

describe('RR-E3 bulk status never offers a status that needs a loss reason', () => {
  it('defaults: no Lost, no Not interested, no deal-driven Sold', () => {
    const ids = bulkStatusOptions(DEFAULT_STATUSES).map(status => status.id)
    expect(ids).not.toContain('sm-lost')
    expect(ids).not.toContain('pre-not-interested')
    expect(ids).not.toContain('sm-sold')
    expect(bulkStatusOptions(DEFAULT_STATUSES).every(status => !status.needsLossReason && !status.dealDriven)).toBe(true)
  })

  it('False enquiry needs a loss reason by default, so it is not in the bulk menu; the admin can turn that off', () => {
    expect(DEFAULT_STATUSES.find(status => status.id === 'pre-false-enquiry')?.needsLossReason).toBe(true)
    expect(bulkStatusOptions(DEFAULT_STATUSES).map(status => status.id)).not.toContain('pre-false-enquiry')
    const doc = updateStatus({ statuses: DEFAULT_STATUSES, groups: [...new Set(DEFAULT_STATUSES.map(status => status.group))], dealStageRules: {} }, 'pre-false-enquiry', { needsLossReason: false })
    expect(bulkStatusOptions(doc.statuses).map(status => status.id)).toContain('pre-false-enquiry')
  })

  it('an empty status list gives an empty menu; every status flagged gives an empty menu', () => {
    expect(bulkStatusOptions([])).toEqual([])
    expect(bulkStatusOptions(DEFAULT_STATUSES.map(status => ({ ...status, needsLossReason: true })))).toEqual([])
  })
})

describe('RR-E4 forecast drops neglected leads', () => {
  const statuses = DEFAULT_STATUSES
  const forecast = (leads: Row[], neglectedDays?: number) => buildForecast({ leads, statuses, now: NOW, neglectedDays })
  const fresh = { id: 'F', status: 'sm-fresh-visit-done', lastContactAt: ago(1) }
  const stale = { id: 'S', status: 'sm-fresh-visit-done', lastContactAt: ago(30) }

  it('a neglected lead adds 0 and is counted in staleLeads; a fresh one is unchanged', () => {
    const both = forecast([fresh, stale], 7)
    const alone = forecast([fresh], 7)
    expect(both.total).toBe(alone.total)
    expect(both.openLeads).toBe(1)
    expect(both.staleLeads).toBe(1)
    expect(alone.total).toBeGreaterThan(0)
  })

  it('missing neglectedDays keeps the old behaviour: nothing is dropped', () => {
    const result = forecast([fresh, stale])
    expect(result.staleLeads).toBe(0)
    expect(result.openLeads).toBe(2)
  })

  it('NaN or negative neglectedDays falls back to the default (7 days)', () => {
    const eightDays = { ...fresh, lastContactAt: ago(8) }
    const sixDays = { ...fresh, id: 'G', lastContactAt: ago(6) }
    for (const days of [Number.NaN, -1, -30]) {
      const result = forecast([eightDays, sixDays], days)
      expect(result.staleLeads).toBe(1)
      expect(result.openLeads).toBe(1)
    }
  })

  // The admin setting is clamped to 1-365, so 0 never reaches buildForecast from the app.
  it('the admin setting never yields 0 or a negative number of days', () => {
    expect(sanitizeLeadViews({ neglected: { days: 0 } }).neglected.days).toBe(7)
    expect(sanitizeLeadViews({ neglected: { days: -5 } }).neglected.days).toBe(7)
    expect(sanitizeLeadViews({ neglected: { days: 'x' } }).neglected.days).toBe(7)
  })

  it('neglectedDays 0 passed directly drops every lead with a past contact (documented behaviour)', () => {
    const result = forecast([{ ...fresh, lastContactAt: ago(0, 60_000) }], 0)
    expect(result.staleLeads).toBe(1)
  })

  it('contacted exactly N days ago is still fresh; 1 ms older is stale', () => {
    expect(forecast([{ ...fresh, lastContactAt: ago(7) }], 7).staleLeads).toBe(0)
    expect(forecast([{ ...fresh, lastContactAt: ago(7, 1) }], 7).staleLeads).toBe(1)
  })

  it('no contact date falls back to created; neither date means never neglected', () => {
    expect(forecast([{ id: 'A', status: 'sm-fresh-visit-done', created: ago(40) }], 7).staleLeads).toBe(1)
    const none = forecast([{ id: 'B', status: 'sm-fresh-visit-done' }], 7)
    expect(none.staleLeads).toBe(0)
    expect(none.openLeads).toBe(1)
  })

  it('final, archived and unknown-status leads are neither open nor stale', () => {
    const result = forecast([{ id: 'A', status: 'sm-lost', created: ago(90) }, { id: 'B', status: 'sm-fresh-visit-done', archived: true, created: ago(90) }, { id: 'C', status: 'nope', created: ago(90) }], 7)
    expect(result.staleLeads).toBe(0)
    expect(result.openLeads).toBe(0)
  })

  it('staleLeads counts every neglected open lead', () => {
    const leads = Array.from({ length: 57 }, (_, index) => ({ id: `S${index}`, status: 'sm-fresh-visit-done', lastContactAt: ago(20) }))
    const result = forecast([...leads, fresh], 7)
    expect(result.staleLeads).toBe(57)
    expect(result.openLeads).toBe(1)
    expect(result.total).toBe(0.4)
  })

  it('the forecast line names the stale count and the admin days', () => {
    expect(source('./DashboardReports.tsx')).toContain('${forecast.staleLeads} not contacted in ${leadViews.neglected.days} days left out')
  })
})

describe('RR-E5 syncLabel: every state x calSync', () => {
  const cases: Array<[Parameters<typeof syncLabel>[0], string, ReturnType<typeof syncLabel>]> = [
    ['Open', 'synced', 'Synced'], ['Open', 'pending', 'Pending'], ['Open', 'error', null], ['Open', '', null], ['Open', 'SYNCED', null], ['Open', 'weird', null],
    ['Done', 'synced', null], ['Done', 'pending', null], ['Done', 'error', null], ['Done', '', null],
    ['Cancelled', 'synced', null], ['Cancelled', 'pending', null], ['Cancelled', 'error', null], ['Cancelled', '', null],
  ]
  it.each(cases)('%s + "%s" -> %s', (state, calSync, expected) => expect(syncLabel(state, calSync)).toBe(expected))

  // vitest.config.mjs collects src/**/*.test.ts only, so the RR-E5 test file written as .tsx never runs.
  it('the RR-E5 test file is named .test.ts so the vitest include pattern collects it', () => {
    expect(source('../../vitest.config.mjs')).toContain('src/**/*.test.ts')
    expect(existsSync(fileURLToPath(new URL('../pages/Tasks.rr.test.ts', import.meta.url)))).toBe(true)
    expect(existsSync(fileURLToPath(new URL('../pages/Tasks.rr.test.tsx', import.meta.url)))).toBe(false)
  })
})

describe('RR-E6 missingVisitFields and visitDoneRequires', () => {
  it('an empty required list means nothing is missing, whatever the lead', () => {
    expect(missingVisitFields([], undefined)).toEqual([])
    expect(missingVisitFields([], { config: '' })).toEqual([])
  })

  it('a missing lead means every required field is missing', () => {
    expect(missingVisitFields(['config', 'budgetRange'], undefined)).toEqual(['config', 'budgetRange'])
  })

  it('undefined, null, empty and whitespace-only strings are missing', () => {
    expect(missingVisitFields(['a', 'b', 'c', 'd'], { a: undefined, b: null, c: '', d: ' \t\n ' })).toEqual(['a', 'b', 'c', 'd'])
  })

  it('0 and false are values, not blanks', () => {
    expect(missingVisitFields(['a', 'b'], { a: 0, b: false })).toEqual([])
  })

  it('unknown keys the lead does not have are reported missing in admin order', () => {
    expect(missingVisitFields(['zzCustom', 'config'], { config: 'c1' })).toEqual(['zzCustom'])
  })

  it('config and budget range present means no extra step', () => {
    expect(missingVisitFields(DEFAULT_FORMS.visitDoneRequires, { config: 'c-3bhk', budgetRange: 'b-1-2cr' })).toEqual([])
  })

  // The leads table treats a numeric budget as "has a budget" (App.tsx budget column hasValue); the visit-done step does not.
  it('a lead with a legacy numeric budget but no budgetRange is not asked for a budget again', () => {
    expect(missingVisitFields(DEFAULT_FORMS.visitDoneRequires, { config: 'c-3bhk', budget: 15000000 })).toEqual([])
  })

  it('sanitize: non-array keeps defaults, duplicates collapse, bad keys drop, cap at 60', () => {
    expect(sanitizeForms({ visitDoneRequires: null }).visitDoneRequires).toEqual(['config', 'budgetRange'])
    expect(sanitizeForms({ visitDoneRequires: ['config', 'config', ' config', '', '__proto__x', 'a'.repeat(41)] }).visitDoneRequires).toEqual(['config'])
    expect(sanitizeForms({ visitDoneRequires: Array.from({ length: 80 }, (_, index) => `f${index}`) }).visitDoneRequires).toHaveLength(60)
  })

  it('DEFAULT_FORMS list is not shared with a sanitized copy', () => {
    const forms = sanitizeForms(undefined)
    forms.visitDoneRequires.push('email')
    expect(DEFAULT_FORMS.visitDoneRequires).toEqual(['config', 'budgetRange'])
  })
})

describe('RR-E6 Tasks visit-done step (source shape)', () => {
  const tasks = source('../pages/Tasks.tsx')
  const complete = tasks.slice(tasks.indexOf('const complete = '), tasks.indexOf('setFeedback(null)\n  }', tasks.indexOf('const complete = ')))

  it('opens the dialog when a required lead field is missing even without feedback fields', () => {
    expect(tasks).toContain('feedbackDefs(fields, role.id).length || missingFor(item).length')
  })

  it('Complete is blocked while any required field is still blank', () => {
    expect(complete).toMatch(/const missing = missingFor\(feedback\)\.filter\(key => !String\(leadEntered\[key\] \?\? ''\)\.trim\(\)\)/)
    expect(complete).toMatch(/if \(!checked\.ok \|\| missing\.length\) return/)
  })

  it('patches the lead before the visit', () => {
    const lead = complete.indexOf('actions.patchLead!(')
    const visit = complete.indexOf('actions.patchVisit(')
    expect(lead).toBeGreaterThan(-1)
    expect(visit).toBeGreaterThan(lead)
  })

  it('no extra step without patchLead or without a lead id', () => {
    expect(tasks).toContain('actions.patchLead && item.leadId ? missingVisitFields(')
  })

  // patchLead is typed `=> void` and called fire-and-forget, so a failed lead write still marks the visit done.
  it('a failed lead patch stops the visit from being marked done (lead patch is awaited or checked)', () => {
    expect(complete).toMatch(/await actions\.patchLead|if \(!\(?await actions\.patchLead|\.then\(/)
  })
})
