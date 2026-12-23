// What the purchase pages share: the callables, the words for each status, and money and dates as shown.
import { useCallback, useEffect, useState } from 'react'
import type { Item as Choice, ProcSettings } from '../../functions/src/procurement/procLib'
import { callFn } from '../crm/receivablesClient'
import { inrExact } from '../data/util'
import { rupeesToPaise } from '../pages/crmSettings/financeSettingsForm'
import type { BadgeTone } from '../ui/Badge'

export type Lists = {
  settings: ProcSettings
  projects: { id: string; label: string; active: boolean }[]
  names: Record<string, string>
  me: string
  isAdmin: boolean
  can: { request: boolean; buy: boolean; store: boolean }
  version?: number
  villas?: { id: string; label: string; projectId: string }[]
  roles?: { id: string; label: string }[]
}
export type ListOf<Row> = Lists & { rows: Row[]; more: boolean }

export type CatalogueItem = { id: string; name: string; categoryId: string; unitId: string; gstRateBp: number; hsn: string; active: boolean; version: number }
export type History = { at: string; by: string; action: string; note?: string }
export type Status = 'draft' | 'pending-approval' | 'approved' | 'rejected' | 'cancelled'
export type ReqLine = { itemId: string; name: string; unitId: string; qty: number; estRatePaise: number; amountPaise: number }
export type Requisition = {
  id: string; number: string; projectId: string; neededBy: string; note: string; lines: ReqLine[]; totalPaise: number
  status: Status; version: number; history: History[]; createdBy: string; createdAt: string
}
export type RfqLine = { itemId: string; name: string; unitId: string; qty: number }
export type Rfq = {
  id: string; number: string; requisitionId: string; projectId: string; vendorIds: string[]; dueDate: string; lines: RfqLine[]
  status: 'open' | 'awarded' | 'cancelled'; version: number; history: History[]
  selection?: { quoteId: string; vendorId: string; totalPaise: number; lowestPaise: number; reason: string; by: string; at: string }
}
export type Quote = {
  id: string; vendorId: string; vendorName: string; lines: { itemId: string; ratePaise: number; gstRateBp: number; amountPaise: number }[]
  totalPaise: number; taxablePaise: number; deliveryDays: number; note: string; late: boolean; lowest: boolean; receivedOn: string; version: number
}
export type VendorRow = { id: string; name: string; archived: boolean; kycState: string }

export type Loaded<T> = { data: T | null; error: string; stale: boolean; reload: () => void }

// One callable's answer, fetched again on reload(). The old answer stays on screen while the new one is on its way.
export function useCallable<T>(name: string, request: Record<string, unknown>): Loaded<T> {
  const key = JSON.stringify(request)
  const [state, setState] = useState<{ key: string; round: number; data: T | null; error: string }>({ key, round: -1, data: null, error: '' })
  const [round, setRound] = useState(0)
  useEffect(() => {
    let live = true
    callFn<T>(name, JSON.parse(key)).then(result => {
      if (!live) return
      // Say who can open the page. The retention list is opened by finance rights, not by these pages' roles.
      const where = name.startsWith('proc') ? 'Purchase' : name.startsWith('con') && name !== 'conRetentionList' ? 'Construction cost' : ''
      const refused = !result.ok && result.error === 'Not permitted' && where
      setState(current => (result.ok ? { key, round, data: result.data, error: '' } : { key, round, data: current.key === key ? current.data : null, error: refused ? `Not permitted. An admin can add your role under ${where}, Settings.` : result.error }))
    })
    return () => { live = false }
  }, [name, key, round])
  const reload = useCallback(() => setRound(value => value + 1), [])
  // Stale until the latest read has answered well: nothing is sent against what is on screen till then.
  return state.key === key ? { data: state.data, error: state.error, stale: state.round !== round || !!state.error, reload } : { data: null, error: '', stale: true, reload }
}

export const useProcList = <Row>(kind: 'item' | 'requisition' | 'rfq' | 'order' | 'grn' | 'level' | 'move') => useCallable<ListOf<Row>>('procList', { kind })

// '' when it worked, else what to show.
export async function send(name: string, data: Record<string, unknown>): Promise<string> {
  const result = await callFn(name, data)
  return result.ok ? '' : result.error
}

// One write at a time. A refused one reads the records again and leaves what was typed where it is.
export function useWrite(onRefused?: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async <T = Record<string, unknown>>(name: string, data: Record<string, unknown>): Promise<T | null> => {
    setError('')
    setBusy(true)
    const result = await callFn<T>(name, data)
    setBusy(false)
    if (result.ok) return result.data
    setError(result.error)
    onRefused?.()
    return null
  }
  return { busy, error, setError, run }
}

export const money = (paise: number) => inrExact(paise / 100)
export const toPaise = rupeesToPaise
export const personName = (names: Record<string, string>, email: string) => names[email.toLowerCase()] ?? 'Someone no longer listed'
export const labelOf = (list: { id: string; label: string }[], id: string) => list.find(row => row.id === id)?.label ?? id
export const qtyText = (units: Choice[], qty: number, unitId: string) => `${qty.toLocaleString('en-IN')} ${labelOf(units, unitId)}`

export const STATUS: Record<Status, { tone: BadgeTone; label: string }> = {
  draft: { tone: 'mute', label: 'Draft' }, 'pending-approval': { tone: 'warn', label: 'Waiting for approval' }, approved: { tone: 'good', label: 'Approved' },
  rejected: { tone: 'bad', label: 'Rejected' }, cancelled: { tone: 'mute', label: 'Cancelled' },
}
export const RFQ_STATUS: Record<Rfq['status'], { tone: BadgeTone; label: string }> = {
  open: { tone: 'info', label: 'Open' }, awarded: { tone: 'good', label: 'Vendor chosen' }, cancelled: { tone: 'mute', label: 'Cancelled' },
}

const HISTORY: Record<string, string> = { receive: 'Received', edit: 'Changed', inspect: 'Inspected', create: 'Created', change: 'Changed', submit: 'Sent for approval', approve: 'Approved', reject: 'Rejected', cancel: 'Cancelled', select: 'Vendor chosen', amend: 'Amended' }
export const historyLabel = (action: string) => HISTORY[action.split(' ')[0]] ?? action

export type LineDraft = { itemId: string; qty: string; rate: string }
export type ReqDraft = { projectId: string; neededBy: string; note: string; lines: LineDraft[] }

const qtyOf = (text: string): number | null => (/^\d+(\.\d{1,3})?$/.test(text.trim()) && Number(text) > 0 ? Number(text) : null)

export const blankLine = (): LineDraft => ({ itemId: '', qty: '', rate: '' })
export const reqDraftOf = (found?: Requisition): ReqDraft => (found
  ? { projectId: found.projectId, neededBy: found.neededBy, note: found.note, lines: found.lines.map(line => ({ itemId: line.itemId, qty: String(line.qty), rate: String(line.estRatePaise / 100) })) }
  : { projectId: '', neededBy: '', note: '', lines: [blankLine()] })

// The first thing wrong, or what procRequisitionSave is sent.
export function reqPayload(draft: ReqDraft): { error: string; data?: Record<string, unknown> } {
  if (!draft.projectId) return { error: 'Choose a project' }
  if (!draft.neededBy) return { error: 'Say when it is needed' }
  const lines: { itemId: string; qty: number; estRatePaise: number }[] = []
  for (const [index, line] of draft.lines.entries()) {
    const qty = qtyOf(line.qty)
    const estRatePaise = toPaise(line.rate)
    if (!line.itemId) return { error: `Line ${index + 1}: choose an item` }
    if (qty === null) return { error: `Line ${index + 1}: give a quantity above zero, at most three decimals` }
    if (!estRatePaise) return { error: `Line ${index + 1}: give an estimated rate in rupees` }
    lines.push({ itemId: line.itemId, qty, estRatePaise })
  }
  if (!lines.length) return { error: 'Add at least one item' }
  if (new Set(lines.map(line => line.itemId)).size !== lines.length) return { error: 'Each item goes on one line' }
  return { error: '', data: { projectId: draft.projectId, neededBy: draft.neededBy, note: draft.note.trim(), lines } }
}

export type QuoteDraft = { lines: { itemId: string; rate: string; gst: string }[]; deliveryDays: string; note: string }

export const quoteDraftOf = (rfq: Rfq, items: CatalogueItem[], quote?: Quote): QuoteDraft => ({
  lines: rfq.lines.map(line => {
    const old = quote?.lines.find(row => row.itemId === line.itemId)
    return { itemId: line.itemId, rate: old ? String(old.ratePaise / 100) : '', gst: String((old?.gstRateBp ?? items.find(item => item.id === line.itemId)?.gstRateBp ?? 0) / 100) }
  }),
  deliveryDays: quote ? String(quote.deliveryDays) : '', note: quote?.note ?? '',
})

export function quotePayload(draft: QuoteDraft, rfq: Rfq): { error: string; data?: Record<string, unknown> } {
  const lines: { itemId: string; ratePaise: number; gstRateBp: number }[] = []
  for (const line of draft.lines) {
    const name = rfq.lines.find(row => row.itemId === line.itemId)?.name ?? line.itemId
    const ratePaise = toPaise(line.rate)
    const gst = Number(line.gst)
    if (!ratePaise) return { error: `Give a rate in rupees for ${name}` }
    if (!line.gst.trim() || !(gst >= 0 && gst <= 100)) return { error: `GST for ${name} is 0 to 100 percent` }
    lines.push({ itemId: line.itemId, ratePaise, gstRateBp: Math.round(gst * 100) })
  }
  const deliveryDays = draft.deliveryDays.trim() ? Number(draft.deliveryDays) : 0
  if (!Number.isInteger(deliveryDays) || deliveryDays < 0 || deliveryDays > 3650) return { error: 'Delivery days is a whole number' }
  return { error: '', data: { lines, deliveryDays, note: draft.note.trim() } }
}

export type OrderLine = { itemId: string; name: string; unitId: string; qty: number; ratePaise: number; gstRateBp: number; amountPaise: number }
export type PriceAlert = { itemId: string; name: string; ratePaise: number; lastPaise: number; lastOrder: string; vendorName: string; upPct: number }
export type Order = {
  id: string; number: string; requisitionId: string; rfqId?: string; vendorId: string; vendorName: string; projectId: string; lines: OrderLine[]
  taxablePaise: number; tax: { cgst: number; sgst: number; igst: number }; totalPaise: number; terms: string; deliveryDate: string
  status: Status; version: number; revision: number; priceAlerts?: PriceAlert[]; history: History[]; createdBy: string; createdAt: string
}
export type GrnLine = { itemId: string; name: string; unitId: string; receivedQty: number; acceptedQty: number; reason: string }
export type Grn = {
  id: string; number: string; orderId: string; orderNumber: string; vendorName: string; storeId: string; receivedOn: string; challanNo: string; note: string
  lines: GrnLine[]; status: 'received' | 'inspected' | 'cancelled'; version: number; billId?: string; history: History[]
}
export type Level = { id: string; storeId: string; itemId: string; name: string; unitId: string; qty: number; reorderQty: number; reorderVersion: number; low: boolean }
export type Move = { id: string; storeId: string; itemId: string; name: string; unitId: string; qty: number; kind: 'receipt' | 'issue' | 'reversal' | 'adjustment' | 'transfer'; villaId?: string; ref: string; note: string; date: string; by: string }

export const GRN_STATUS: Record<Grn['status'], { tone: BadgeTone; label: string }> = {
  received: { tone: 'warn', label: 'To be inspected' }, inspected: { tone: 'good', label: 'Inspected' }, cancelled: { tone: 'mute', label: 'Cancelled' },
}
export const MOVE_KIND: Record<Move['kind'], string> = { receipt: 'Received', issue: 'Issued', reversal: 'Reversed', adjustment: 'Count adjustment', transfer: 'Transfer' }

export const todayIst = (now = new Date()) => now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })

// A quantity of up to three decimals, or null. Zero is allowed only where a count or an acceptance can be nothing.
export const quantity = (text: string, zero = false): number | null => (/^\d+(\.\d{1,3})?$/.test(text.trim()) && (zero || Number(text) > 0) ? Number(text) : null)

export type OrderDraft = { requisitionId: string; vendorId: string; rfqId: string; deliveryDate: string; terms: string; lines: { itemId: string; name: string; unitId: string; qty: string; rate: string; gst: string }[] }

export function orderPayload(draft: OrderDraft): { error: string; data?: Record<string, unknown> } {
  if (!draft.requisitionId) return { error: 'Choose a requisition' }
  if (!draft.vendorId) return { error: 'Choose a vendor' }
  if (!draft.deliveryDate) return { error: 'Say when delivery is due' }
  const lines: { itemId: string; qty: number; ratePaise: number; gstRateBp: number }[] = []
  // A blank quantity leaves that item for another order.
  for (const line of draft.lines.filter(row => row.qty.trim())) {
    const qty = quantity(line.qty)
    const ratePaise = toPaise(line.rate)
    const gst = Number(line.gst)
    if (qty === null) return { error: `Give a quantity above zero for ${line.name}` }
    if (!ratePaise) return { error: `Give a rate in rupees for ${line.name}` }
    if (!line.gst.trim() || !(gst >= 0 && gst <= 100)) return { error: `GST for ${line.name} is 0 to 100 percent` }
    lines.push({ itemId: line.itemId, qty, ratePaise, gstRateBp: Math.round(gst * 100) })
  }
  if (!lines.length) return { error: 'Order at least one item' }
  const { requisitionId, vendorId, rfqId, deliveryDate } = draft
  return { error: '', data: { requisitionId, vendorId, rfqId, deliveryDate, terms: draft.terms.trim(), lines } }
}
