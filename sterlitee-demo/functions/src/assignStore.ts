import type { Firestore } from 'firebase-admin/firestore'
import { eligibleNames, ownerStats, pickWeighted, sanitizeAssign, staffRoles, type Candidate } from './crm/assignLib'
import { parseStatusRules } from './crm/leadTriggersLib'
import { toMs } from './crm/scoringLib'
import { pickAssignee } from './googleAdsLib'

// The intake owner: weighted by the admin's settings, or plain round-robin when the admin switched weighting off.
// Reading the leads is best effort: if it fails, intake falls back to round-robin rather than losing the lead.
export async function chooseAssignee(db: Firestore, assignees: unknown, nextIndex: unknown, away: ReadonlySet<string>, accessDoc: unknown, now = new Date()): Promise<{ exec: string; nextIndex: number }> {
  const names = Array.isArray(assignees) ? assignees.filter((item): item is string => typeof item === 'string' && !!item) : []
  const pointer = typeof nextIndex === 'number' && nextIndex >= 0 ? Math.floor(nextIndex) : 0
  try {
    const settings = sanitizeAssign(((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: { assignment?: unknown } } | undefined)?.doc?.assignment)
    if (!settings.enabled || !names.length) return pickAssignee(names, pointer, away)
    // Only the fields the stats read, so the scan does not pull whole lead documents.
    const leadsRef = db.collection('crm_leads')
    const [leads, rules] = await Promise.all([(typeof leadsRef.select === 'function' ? leadsRef.select('exec', 'status', 'archived', 'created') : leadsRef).get(), db.doc('shared_documents/lead_settings').get()])
    const finals = new Set(parseStatusRules(rules.data()).filter(rule => rule.isFinal).map(rule => rule.id))
    const stats = ownerStats(leads.docs.map(item => item.data()), finals, now, lead => toMs(lead.created))
    const roles = staffRoles(accessDoc)
    const roleOf = (name: string) => roles[name.trim().toLowerCase()] ?? ''
    const candidates: Candidate[] = eligibleNames(names, roleOf, settings).map(index => {
      const stat = stats[names[index].trim().toLowerCase()]
      return { name: names[index], index, role: roleOf(names[index]), away: away.has(names[index]), openLeads: stat?.open ?? 0, won90: stat?.won90 ?? 0, total90: stat?.total90 ?? 0 }
    })
    return pickWeighted(candidates, pointer, settings, names.length) ?? pickAssignee(names, pointer, away)
  } catch (error) {
    console.warn('weighted assignment failed, using round-robin', error)
    return pickAssignee(names, pointer, away)
  }
}
