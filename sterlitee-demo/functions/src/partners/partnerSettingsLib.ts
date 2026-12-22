// The `partners` key of crm_settings, and the partner approval type. Pure; the client imports it.
import { registerApprovalType, type ApprovalBand } from '../crm/approvalsLib'

export type PartnerKind = 'cp' | 'agency'
export type KycDocType = { id: string; label: string; mandatory: boolean }
export type PartnerSettings = {
  // false: a new partner is active as soon as it is saved.
  approvalRequired: boolean
  // Days before an expiry on which admins are alerted; they are also told once it has passed.
  alertDays: number[]
  kycDocs: KycDocType[]
  // How long a customer registration stays with the partner who made it; 0 = no protection.
  protectionDays: number
  // Customer phone numbers reach the partner portal masked by the server.
  maskPortalPhones: boolean
  // true: a partner added to a company lead after it was created earns nothing until an attribution request is approved.
  firstPartnerApproval: boolean
}

export const DEFAULT_PARTNERS: PartnerSettings = {
  approvalRequired: true,
  alertDays: [60, 30, 7],
  protectionDays: 60,
  maskPortalPhones: false,
  firstPartnerApproval: true,
  kycDocs: [
    { id: 'pan', label: 'PAN card', mandatory: true },
    { id: 'rera', label: 'RERA certificate', mandatory: true },
    { id: 'gst', label: 'GST certificate', mandatory: false },
    { id: 'cheque', label: 'Cancelled cheque', mandatory: true },
    { id: 'address', label: 'Address proof', mandatory: false },
  ],
}

export const PARTNER_APPROVAL = 'partner'
export const PARTNER_APPROVAL_CHAIN: ApprovalBand[] = [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }]
registerApprovalType(PARTNER_APPROVAL, PARTNER_APPROVAL_CHAIN)

const record = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {})

function kycDocs(raw: unknown): KycDocType[] {
  if (!Array.isArray(raw)) return structuredClone(DEFAULT_PARTNERS.kycDocs)
  const docs = new Map<string, KycDocType>()
  for (const item of raw) {
    const { id, label, mandatory } = record(item)
    const name = typeof label === 'string' ? label.trim().slice(0, 60) : ''
    if (typeof id === 'string' && /^[\w-]{1,40}$/.test(id) && name && !docs.has(id)) docs.set(id, { id, label: name, mandatory: mandatory === true })
  }
  // Only junk is not the same as an admin emptying the list.
  return docs.size || !raw.length ? [...docs.values()] : structuredClone(DEFAULT_PARTNERS.kycDocs)
}

export function partnerSettings(raw: unknown): PartnerSettings {
  const stored = record(raw)
  const given = Array.isArray(stored.alertDays) ? stored.alertDays : DEFAULT_PARTNERS.alertDays
  const valid = given.filter((day): day is number => Number.isInteger(day) && day >= 0 && day <= 365)
  const days = valid.length || !given.length ? valid : DEFAULT_PARTNERS.alertDays
  return {
    approvalRequired: typeof stored.approvalRequired === 'boolean' ? stored.approvalRequired : DEFAULT_PARTNERS.approvalRequired,
    alertDays: [...new Set(days)].sort((a, b) => b - a).slice(0, 10),
    kycDocs: kycDocs(stored.kycDocs),
    firstPartnerApproval: typeof stored.firstPartnerApproval === 'boolean' ? stored.firstPartnerApproval : DEFAULT_PARTNERS.firstPartnerApproval,
    maskPortalPhones: typeof stored.maskPortalPhones === 'boolean' ? stored.maskPortalPhones : DEFAULT_PARTNERS.maskPortalPhones,
    protectionDays: Number.isInteger(stored.protectionDays) && Number(stored.protectionDays) >= 0 && Number(stored.protectionDays) <= 3650 ? Number(stored.protectionDays) : DEFAULT_PARTNERS.protectionDays,
  }
}
