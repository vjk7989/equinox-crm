// Vendor field checks shared by the server (vendors.ts) and the vendor dialog. Pure, no I/O.
export const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/

export type VendorField = 'name' | 'kindId' | 'pan' | 'gstin' | 'tdsSection' | 'termsDays' | 'bankLast4'
export type VendorProblem = { field: VendorField; message: string }

// Values are already trimmed; pan and gstin upper-cased; termsDays is the raw value (blank means the 30-day default).
export function vendorProblems(v: { name: string; kindId: string; pan: string; gstin: string; tdsSection: string; termsDays: unknown; bankLast4: string }, ctx: { kindIds: string[]; tdsIds: string[] }): VendorProblem[] {
  const out: VendorProblem[] = []
  if (!v.name) out.push({ field: 'name', message: 'Name is required' })
  if (!ctx.kindIds.includes(v.kindId)) out.push({ field: 'kindId', message: 'Choose a vendor kind from the list' })
  if (v.pan && !PAN_PATTERN.test(v.pan)) out.push({ field: 'pan', message: 'PAN is not valid' })
  if (v.gstin && !GSTIN_PATTERN.test(v.gstin)) out.push({ field: 'gstin', message: 'GSTIN is not valid' })
  if (v.pan && v.gstin && v.gstin.slice(2, 12) !== v.pan) out.push({ field: 'gstin', message: 'GSTIN does not match the PAN' })
  if (v.tdsSection && !ctx.tdsIds.includes(v.tdsSection)) out.push({ field: 'tdsSection', message: 'TDS section is not active' })
  const terms = v.termsDays === undefined || v.termsDays === '' ? 30 : Number(v.termsDays)
  if (!Number.isInteger(terms) || terms < 0 || terms > 3650) out.push({ field: 'termsDays', message: 'Payment terms must be 0 to 3650 days' })
  if (v.bankLast4 && !/^\d{4}$/.test(v.bankLast4)) out.push({ field: 'bankLast4', message: 'Give only the last 4 digits of the account' })
  return out
}
