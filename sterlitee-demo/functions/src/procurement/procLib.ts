// Procurement: the module's settings, line arithmetic and its approval types. Pure; the browser may import it.
import { FINANCE_APPROVAL_TYPES, registerApprovalType, type ApprovalBand } from '../crm/approvalsLib'

export const REQUISITION_APPROVAL = 'requisition'
export const REQUISITION_CHAIN: ApprovalBand[] = [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }]
registerApprovalType(REQUISITION_APPROVAL, REQUISITION_CHAIN)
// Amounts are paise: shown in rupees, with no reduce button.
export const ORDER_APPROVAL = 'purchase-order'
export const ORDER_CHAIN: ApprovalBand[] = [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }]
registerApprovalType(ORDER_APPROVAL, ORDER_CHAIN)
export const RELEASE_APPROVAL = 'bill-release'
export const RELEASE_CHAIN: ApprovalBand[] = [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }]
registerApprovalType(RELEASE_APPROVAL, RELEASE_CHAIN)
export const KYC_APPROVAL = 'vendor-kyc'
export const KYC_CHAIN: ApprovalBand[] = [{ upTo: null, steps: [{ kind: 'role', role: 'admin' }] }]
registerApprovalType(KYC_APPROVAL, KYC_CHAIN)
FINANCE_APPROVAL_TYPES.push(REQUISITION_APPROVAL, ORDER_APPROVAL, RELEASE_APPROVAL)

export type Item = { id: string; label: string; active: boolean }
export type ProcSettings = { units: Item[]; categories: Item[]; requestRoles: string[]; buyRoles: string[]; viewRoles: string[]; storeRoles: string[]; stores: Item[]; poRequiredKinds: ('bill' | 'expense')[]; holdDuplicates: boolean; requireVendorKyc: boolean; kycDocs: Item[]; priceAlertPct: number; qtyTolerancePct: number; amountTolerancePct: number }
export type Line = { itemId: string; name: string; unitId: string; qty: number }

export const MAX_LINES = 100
export const MAX_PAISE = 100_000_000_000

type Row = Record<string, unknown>
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
const item = (id: string, label: string): Item => ({ id, label, active: true })

function items(raw: unknown, fallback: Item[]): Item[] {
  if (!Array.isArray(raw)) return fallback.map(row => ({ ...row }))
  const out: Item[] = []
  for (const row of raw as Row[]) {
    const label = text(row?.label, 60)
    const id = slug(text(row?.id, 40) || label)
    if (label && id && out.length < 100 && !out.some(other => other.id === id)) out.push({ id, label, active: row.active !== false })
  }
  return out
}
const roles = (value: unknown): string[] => (Array.isArray(value) ? [...new Set(value.map(role => text(role, 40)).filter(Boolean))].slice(0, 20) : [])

// How far an order may go over its requisition, in percent. None unless the admin sets one.
const percent = (value: unknown) => (typeof value === 'number' && value > 0 && value <= 100 ? value : 0)

export function sanitizeProcSettings(raw: unknown): ProcSettings {
  const stored = (raw && typeof raw === 'object' ? raw : {}) as Row
  return {
    units: items(stored.units, [item('nos', 'Numbers'), item('bag', 'Bag'), item('kg', 'Kg'), item('tonne', 'Tonne'), item('cum', 'Cubic metre'), item('sqm', 'Square metre'), item('rm', 'Running metre'), item('ltr', 'Litre')]),
    categories: items(stored.categories, [item('civil', 'Civil'), item('electrical', 'Electrical'), item('plumbing', 'Plumbing'), item('finishing', 'Finishing'), item('other', 'Other')]),
    requestRoles: roles(stored.requestRoles), buyRoles: roles(stored.buyRoles), viewRoles: roles(stored.viewRoles), storeRoles: roles(stored.storeRoles),
    stores: items(stored.stores, [item('main', 'Main store')]),
    poRequiredKinds: (['bill', 'expense'] as const).filter(kind => Array.isArray(stored.poRequiredKinds) && stored.poRequiredKinds.includes(kind)),
    holdDuplicates: stored.holdDuplicates === true,
    requireVendorKyc: stored.requireVendorKyc === true,
    kycDocs: items(stored.kycDocs, [item('pan', 'PAN card'), item('gst', 'GST certificate'), item('cheque', 'Cancelled cheque')]),
    // A rate more than this far above the last approved one is pointed out.
    priceAlertPct: typeof stored.priceAlertPct === 'number' && stored.priceAlertPct >= 0 && stored.priceAlertPct <= 100 ? stored.priceAlertPct : 5,
    qtyTolerancePct: percent(stored.qtyTolerancePct), amountTolerancePct: percent(stored.amountTolerancePct),
  }
}

// An item left out of a save is kept but switched off: records still name it.
export const keepItems = (next: Item[], previous: Item[]): Item[] =>
  [...next, ...previous.filter(old => !next.some(row => row.id === old.id)).map(old => ({ ...old, active: false }))]

// Up to three decimals, so quantities add up exactly as thousandths.
export const validQty = (value: unknown): value is number => typeof value === 'number' && value > 0 && value <= 1_000_000_000 && Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6
export const validRate = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_PAISE
export const lineAmount = (qty: number, ratePaise: number): number => Math.round((Math.round(qty * 1000) * ratePaise) / 1000)

type Ordered = { lines: { itemId: string; qty: number }[]; taxablePaise: number }
export const milli = (qty: number) => Math.round(qty * 1000)
// The most that may be taken against an ordered or requisitioned quantity, in thousandths.
export const allowedMilli = (qty: number, settings: ProcSettings) => Math.floor((milli(qty) * (100 + settings.qtyTolerancePct)) / 100 + 1e-6)

export type Receipt = { status: 'received' | 'inspected' | 'cancelled'; lines: { itemId: string; receivedQty: number; acceptedQty: number }[] }
// Thousandths of each item already taken against an order. Once inspected, only what was accepted counts.
export function takenOf(receipts: Receipt[]): Map<string, number> {
  const taken = new Map<string, number>()
  for (const receipt of receipts) {
    if (receipt.status === 'cancelled') continue
    for (const line of receipt.lines) taken.set(line.itemId, (taken.get(line.itemId) ?? 0) + milli(receipt.status === 'inspected' ? line.acceptedQty : line.receivedQty))
  }
  return taken
}

// Why these orders together go beyond the requisition, or '' when they stay within it. Amounts are compared before GST.
export function overRequisition(requisition: { lines: Line[]; totalPaise: number }, orders: Ordered[], settings: ProcSettings): string {
  const taken = new Map<string, number>()
  for (const line of orders.flatMap(order => order.lines)) taken.set(line.itemId, (taken.get(line.itemId) ?? 0) + milli(line.qty))
  for (const [itemId, qty] of taken) {
    const asked = requisition.lines.find(line => line.itemId === itemId)
    if (!asked) return 'An item is not on the requisition'
    if (qty > allowedMilli(asked.qty, settings)) return `More ${asked.name} than was requisitioned`
  }
  const amount = orders.reduce((sum, order) => sum + order.taxablePaise, 0)
  return amount > Math.floor((requisition.totalPaise * (100 + settings.amountTolerancePct)) / 100 + 1e-6) ? 'The amount is more than was requisitioned' : ''
}
