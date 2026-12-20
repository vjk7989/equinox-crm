import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import { NOT_FILLED, isBlank, planMerge } from '../../functions/src/crm/mergeLib'

type Row = Record<string, unknown>
export type MergeResult = { ok: true; moved: Record<string, number>; already: boolean } | { ok: false; error: string }
export type PreviewRow = { key: string; primary: unknown; other: unknown; winner: 'primary' | 'other' }

// Every field either lead has, and whose value the merged lead keeps: the primary's unless it is blank.
export function mergePreview(primary: Row, other: Row): PreviewRow[] {
  const fill = planMerge(primary, other, '').fill
  const keys = [...new Set([...Object.keys(primary), ...Object.keys(other)])].filter(key => !NOT_FILLED.has(key) && !(isBlank(primary[key]) && isBlank(other[key])))
  return keys.map(key => ({ key, primary: primary[key], other: other[key], winner: key in fill ? 'other' : 'primary' }))
}

// Case-insensitive match on name, phone digits, email or id; the lead being kept is never offered.
export function findMergeCandidates(leads: Row[], primaryId: string, queryText: string, limit = 8): Row[] {
  const needle = queryText.trim().toLowerCase()
  const digits = needle.replace(/\D/g, '')
  if (needle.length < 2) return []
  return leads.filter(lead => String(lead.id) !== primaryId && lead.archived !== true && lead.archived !== 1 && isBlank(lead.mergedInto)
    && (String(lead.name ?? '').toLowerCase().includes(needle) || String(lead.email ?? '').toLowerCase().includes(needle) || String(lead.id).toLowerCase().includes(needle) || (digits.length >= 3 && String(lead.phone ?? '').replace(/\D/g, '').includes(digits)))).slice(0, limit)
}

export async function mergeLeads(primaryId: string, otherId: string): Promise<MergeResult> {
  try {
    const response = await httpsCallable(functions, 'mergeLeads')({ primaryId, otherId })
    const body = (response.data ?? {}) as { merged?: boolean; moved?: Record<string, number> }
    return { ok: true, moved: body.moved ?? {}, already: body.merged === false }
  } catch (caught) {
    const { code, message } = (caught && typeof caught === 'object' ? caught : {}) as { code?: unknown; message?: unknown }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Only admins can merge leads' }
    return { ok: false, error: typeof message === 'string' && message && !/^functions\//.test(message) ? message : 'The merge failed. Nothing was deleted; try again.' }
  }
}
