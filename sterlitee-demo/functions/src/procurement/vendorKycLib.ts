// Whether a vendor's KYC still stands (R9.1). Pure; the browser may import it.
import { GSTIN_PATTERN, PAN_PATTERN } from '../crm/vendorLib'

export const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/
export const ACCOUNT_PATTERN = /^\d{6,20}$/
export type KycState = 'not-checked' | 'draft' | 'pending-approval' | 'approved' | 'rejected' | 'changed'

type Row = Record<string, unknown>
// What was approved. The vendor record can be edited elsewhere, so it is compared with this every time.
export const kycSnapshot = (vendor: Row) => [vendor.pan, vendor.gstin, vendor.bankName, vendor.bankLast4].map(value => String(value ?? '')).join('|')

export function kycStateOf(vendor: Row, kyc: Row | undefined): KycState {
  if (!kyc) return 'not-checked'
  if (kyc.status !== 'approved') return kyc.status as KycState
  return kyc.approved === kycSnapshot(vendor) ? 'approved' : 'changed'
}

export const maskAccount = (account: unknown): string => (typeof account === 'string' && account ? `••••${account.slice(-4)}` : '')

export function idProblem(vendor: Row): string {
  const pan = String(vendor.pan ?? '')
  const gstin = String(vendor.gstin ?? '')
  if (!PAN_PATTERN.test(pan)) return 'Add a valid PAN to the vendor first'
  if (gstin && (!GSTIN_PATTERN.test(gstin) || gstin.slice(2, 12) !== pan)) return 'The GSTIN of this vendor is not valid for the PAN'
  return ''
}

// Why a work-order bill is held when the vendor's KYC has lapsed. Approving the KYC again lifts it.
export const KYC_HOLD = 'Vendor KYC is not approved'
