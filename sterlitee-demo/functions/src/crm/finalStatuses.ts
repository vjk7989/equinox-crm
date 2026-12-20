// Which lead statuses are final, resolved the way the client's resolveStatus does (src/crm/leadStatuses.ts): exact id in the admin's
// statuses first, else the legacy id map; with no lead_settings document the default statuses apply.
import { parseStatusRules } from './leadTriggersLib'

// Mirrors LEGACY_STATUS_IDS in src/crm/leadStatuses.ts.
const LEGACY_STATUS_IDS: Record<string, string> = {
  New: 'pre-fresh', Contacted: 'pre-callback', 'Site Visit Scheduled': 'sm-sv-scheduled', 'Site Visit Done': 'sm-fresh-visit-done', Negotiation: 'sm-negotiation',
  Booked: 'sm-sold', Lost: 'sm-lost', 'pre-lost': 'pre-not-interested', 'pre-junk': 'pre-false-enquiry', 'pre-gmeet-fixed': 'sm-sv-scheduled',
  'pre-sv-scheduled': 'sm-sv-scheduled', 'sm-svdnb': 'sm-fresh-visit-done', 'sm-rvdnb': 'sm-revisit-done', 'sm-booking-fo': 'sm-negotiation', 'sm-booked': 'sm-sold',
}

// Every default status id with its isFinal flag (src/crm/leadSettingsDefaults.json); a test keeps the two in step.
export const DEFAULT_STATUS_FINALS: Record<string, boolean> = {
  'pre-fresh': false, 'pre-rnr': false, 'pre-not-reachable': false, 'pre-callback': false, 'pre-interested': false, 'pre-false-enquiry': true, 'pre-not-interested': true,
  'sm-sv-scheduled': false, 'sm-fresh-visit-done': false, 'sm-revisit-scheduled': false, 'sm-revisit-done': false, 'sm-negotiation': false, 'sm-sold': true, 'sm-lost': true,
}

export function isFinalLeadFor(stored: unknown): (lead: Record<string, unknown>) => boolean {
  const rules = parseStatusRules(stored)
  const finals = rules.length ? new Map(rules.map(rule => [rule.id, rule.isFinal])) : new Map(Object.entries(DEFAULT_STATUS_FINALS))
  return lead => {
    const raw = typeof lead.status === 'string' ? lead.status : ''
    const direct = finals.get(raw)
    if (direct !== undefined) return direct
    const legacy = LEGACY_STATUS_IDS[raw]
    return legacy ? finals.get(legacy) === true : false
  }
}
