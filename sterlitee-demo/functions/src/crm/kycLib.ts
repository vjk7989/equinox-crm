// KYC checks. WARN ONLY (user decision Q3): nothing here blocks a booking or a letter.
// Types are local; the kycDocs list itself comes from listsLib (P4-05) later.

export interface KycDoc { id: string; label?: string; mandatory?: boolean; buyerTypes?: string[] }
export interface KycEntry { status?: string; reason?: string; note?: string }
export interface Applicant { role?: string; name?: string; buyerType?: string }
export interface KycCustomer {
  applicants?: Applicant[]
  kyc?: Record<string, Record<string, KycEntry> | undefined>
}
export interface KycLists { kycDocs: KycDoc[] }
export interface MissingKyc { applicant: number; name: string; docId: string; label: string }

export const WAIVER_REASON_MAX = 300

/** Docs required of one buyer type: mandatory, and (no buyerTypes filter or buyerType listed). */
export function requiredDocs(buyerType: string | undefined, kycDocs: KycDoc[]): KycDoc[] {
  const docs = Array.isArray(kycDocs) ? kycDocs : []
  return docs.filter(d => {
    if (!d || d.mandatory !== true) return false
    const bt = Array.isArray(d.buyerTypes) ? d.buyerTypes : []
    return bt.length === 0 || (!!buyerType && bt.includes(buyerType))
  })
}

export function validateWaiver(reason: unknown): { ok: true; reason: string } | { ok: false; error: string } {
  const r = typeof reason === 'string' ? reason.trim() : ''
  if (!r) return { ok: false, error: 'A waiver needs a reason' }
  if (r.length > WAIVER_REASON_MAX) return { ok: false, error: `Waiver reason must be ${WAIVER_REASON_MAX} characters or fewer` }
  return { ok: true, reason: r }
}

/** A doc counts as done when verified, or waived with a valid reason. Co-applicants are included. */
export function missingKyc(customer: KycCustomer | null | undefined, kycDocs: KycDoc[]): MissingKyc[] {
  const out: MissingKyc[] = []
  const apps = Array.isArray(customer?.applicants) ? customer!.applicants! : []
  apps.forEach((a, i) => {
    const k = customer?.kyc
    const entries = (k && typeof k === 'object' ? k[String(i)] : undefined) || {}
    for (const d of requiredDocs(a?.buyerType, kycDocs)) {
      const e = entries[d.id]
      const st = e?.status
      const done = st === 'verified' || (st === 'waived' && validateWaiver(e.reason ?? e.note).ok)
      if (!done) out.push({ applicant: i, name: a?.name || (i === 0 ? 'Primary applicant' : `Applicant ${i + 1}`), docId: d.id, label: d.label || d.id })
    }
  })
  return out
}

/** Informational only. Callers must never use this to refuse an action. */
export function kycWarning(customer: KycCustomer | null | undefined, lists: KycLists): { missing: MissingKyc[]; message: string } {
  const missing = missingKyc(customer, lists?.kycDocs as KycDoc[])
  if (!missing.length) return { missing, message: '' }
  const byWho = new Map<number, string[]>()
  for (const m of missing) byWho.set(m.applicant, [...(byWho.get(m.applicant) || []), m.label])
  const list = [...byWho.entries()].map(([i, labels]) => `${missing.find(m => m.applicant === i)!.name}: ${labels.join(', ')}`).join('; ')
  return { missing, message: `KYC incomplete (${list}). Booking can proceed.` }
}
