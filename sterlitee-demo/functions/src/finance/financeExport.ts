import '../options'
import { FieldValue, getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { formatRupees } from '../crm/moneyLib'
import { payablesAgeing, type StoredBill } from '../crm/payablesLib'
import { dayNumber, istToday } from '../crm/receiptLib'
import { csvText, gstCsv, gstInput, gstOutput, inPeriod, tdsCsv, tdsPayable, tdsReceivable, type GstParts, type RegBill, type RegPayout, type RegReceipt, type TdsReceipt } from '../crm/registersLib'
import { buildTallyXml, type ExportBill, type ExportPayment, type ExportReceipt, type ExportRefund } from '../crm/tallyExportLib'
import { zohoBills, zohoCustomerPayments, zohoVendorPayments } from '../crm/zohoExportLib'
import { TDS_MODE, validDate } from '../receipts'
import { loadFinanceContext, requireFinance } from './financeAccess'

type Row = Record<string, unknown>
export const EXPORT_KINDS = ['tally', 'zoho-payments', 'zoho-bills', 'zoho-vendor-payments', 'gst-output', 'gst-input', 'tds-payable', 'tds-receivable', 'payables-ageing'] as const
type ExportKind = (typeof EXPORT_KINDS)[number]
const MAX_DAYS = 366
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const num = (value: unknown) => (Number.isFinite(value) ? Number(value) : 0)

// A stored Timestamp (or millisecond number) as an IST date; anything else gives undefined.
function istDateOf(value: unknown): string | undefined {
  const ms = typeof value === 'number' ? value : typeof (value as { toMillis?: unknown } | null)?.toMillis === 'function' ? (value as { toMillis: () => number }).toMillis() : undefined
  return ms === undefined ? undefined : istToday(ms)
}
const gstOf = (tax: unknown): number => { const t = (tax ?? {}) as Row; return num(t.cgst) + num(t.sgst) + num(t.igst) }
const partsOf = (tax: unknown): GstParts => {
  const t = (tax ?? {}) as Row
  return { taxablePaise: num(t.taxable ?? t.taxablePaise), cgst: num(t.cgst), sgst: num(t.sgst), igst: num(t.igst) }
}

async function entityDocs(db: Firestore, collection: string, entityId: string): Promise<{ id: string; data: Row }[]> {
  return (await db.collection(collection).where('entityId', '==', entityId).get()).docs.map(doc => ({ id: doc.id, data: doc.data() as Row }))
}

async function namesOf(db: Firestore, collection: string, ids: string[], pick: (data: Row) => string): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))]
  const docs = await Promise.all(unique.map(id => db.doc(`${collection}/${id}`).get()))
  return new Map(unique.map((id, index) => [id, pick((docs[index].data() ?? {}) as Row)]))
}
const customerName = (data: Row) => text(((data.applicants as Row[] | undefined) ?? [])[0]?.name, 120)

function parsePeriod(data: Row): { from: string; to: string } {
  const from = text(data.from, 10), to = text(data.to, 10)
  if (!validDate(from) || !validDate(to)) throw new HttpsError('invalid-argument', 'Choose a start and end date')
  if (from > to) throw new HttpsError('invalid-argument', 'The start date is after the end date')
  if (dayNumber(to) - dayNumber(from) + 1 > MAX_DAYS) throw new HttpsError('invalid-argument', `Choose a period of at most ${MAX_DAYS} days`)
  return { from, to }
}

export const financeExport = onCall({ timeoutSeconds: 120, memory: '512MiB' }, async request => {
  const db = getFirestore()
  const { actor, finance } = await requireFinance(db, request, 'export')
  const data = (request.data ?? {}) as Row
  const kind = text(data.kind, 40) as ExportKind
  if (!(EXPORT_KINDS as readonly string[]).includes(kind)) throw new HttpsError('invalid-argument', 'Choose what to export')
  const period = parsePeriod(data)
  const context = await loadFinanceContext(db)
  const entity = context.entities.find(item => item.id === text(data.entityId, 80))
  if (!entity) throw new HttpsError('invalid-argument', 'Choose a company')
  const warnings: string[] = []
  const tag = `${entity.code || entity.id}-${period.from}-${period.to}`
  let result: { filename: string; mime: string; content: string; count: number }
  const csv = (name: string, content: string, count: number) => ({ filename: `${name}-${tag}.csv`, mime: 'text/csv', content, count })

  const receiptRows = async () => (await entityDocs(db, 'crm_receipts', entity.id)).filter(item => !item.data.reversalOf)
  const billRows = async () => (await entityDocs(db, 'crm_bills', entity.id)).filter(item => item.data.status !== 'cancelled' && item.data.status !== 'rejected')
  const paidPayments = async () => (await entityDocs(db, 'crm_vendor_payments', entity.id)).filter(item => item.data.status === 'paid' && !item.data.reversalOf && inPeriod(text(item.data.paidOn, 10), period))
  const vendorNames = async (ids: string[]) => namesOf(db, 'crm_vendors', ids, data => text(data.name, 120))

  const cashReceipts = async (): Promise<ExportReceipt[]> => {
    const all = (await receiptRows()).filter(item => item.data.status === 'active' && !item.data.opening && item.data.mode !== TDS_MODE && inPeriod(text(item.data.receivedOn, 10), period))
    const names = await namesOf(db, 'crm_customers', all.map(item => text(item.data.customerId, 200)), customerName)
    return all.map(item => ({ id: text(item.data.number, 80) || item.id, date: text(item.data.receivedOn, 10), party: names.get(text(item.data.customerId, 200)) || 'Customer', amountPaise: num(item.data.amountPaise), mode: text(item.data.mode, 40), gstPaise: gstOf(item.data.tax), ref: text(item.data.reference, 100) }))
  }
  const billsOf = async (): Promise<ExportBill[]> => {
    const all = (await billRows()).filter(item => inPeriod(text(item.data.billDate, 10), period))
    const names = await vendorNames(all.map(item => text(item.data.vendorId, 200)))
    return all.map(item => ({ id: text(item.data.number, 80) || item.id, date: text(item.data.billDate, 10), dueDate: text(item.data.dueOn, 10), vendor: names.get(text(item.data.vendorId, 200)) || 'Vendor', headId: text(item.data.headId, 80), taxablePaise: num(item.data.taxablePaise), gstPaise: gstOf(item.data.tax), tdsSection: text(item.data.tdsSection, 40), tdsPaise: num(item.data.tdsPaise) }))
  }
  const paymentsOf = async (): Promise<ExportPayment[]> => {
    const all = await paidPayments()
    const names = await vendorNames(all.map(item => text(item.data.vendorId, 200)))
    return all.map(item => ({ id: text(item.data.number, 80) || item.id, date: text(item.data.paidOn, 10), vendor: names.get(text(item.data.vendorId, 200)) || 'Vendor', amountPaise: num(item.data.amountPaise), mode: text(item.data.mode, 40), ref: text(item.data.reference, 100) }))
  }
  const left = (count: number, what: string) => { if (count) warnings.push(`${count} ${what} left out`) }

  if (kind === 'tally') {
    const refunds = (await entityDocs(db, 'crm_refunds', entity.id)).filter(item => item.data.status === 'paid' && inPeriod(text(item.data.paidOn, 10), period))
    const names = await namesOf(db, 'crm_customers', refunds.map(item => text(item.data.customerId, 200)), customerName)
    const exportRefunds: ExportRefund[] = refunds.map(item => ({ id: text(item.data.number, 80) || item.id, date: text(item.data.paidOn, 10), customer: names.get(text(item.data.customerId, 200)) || 'Customer', amountPaise: num(item.data.amountPaise), mode: text(item.data.mode, 40) }))
    let built: ReturnType<typeof buildTallyXml>
    try {
      built = buildTallyXml({ company: entity.name, receipts: await cashReceipts(), bills: await billsOf(), payments: await paymentsOf(), refunds: exportRefunds }, finance.ledgerMap)
    } catch (error) {
      // An unbalanced or invalid voucher means no file at all, so a half-posted book is never imported.
      throw new HttpsError('failed-precondition', error instanceof Error ? error.message : 'The Tally file could not be built')
    }
    warnings.push(...built.missing.map(item => `Not exported, ledger missing: ${item}`))
    result = { filename: `tally-${tag}.xml`, mime: 'application/xml', content: built.xml, count: built.count }
  } else if (kind === 'zoho-payments') {
    const built = zohoCustomerPayments(await cashReceipts(), finance.ledgerMap)
    warnings.push(...built.missing.map(item => `Not exported, mapping missing: ${item}`))
    result = csv('zoho-customer-payments', built.csv, built.count)
  } else if (kind === 'zoho-bills') {
    const built = zohoBills(await billsOf(), finance.ledgerMap)
    warnings.push(...built.missing.map(item => `Not exported, mapping missing: ${item}`))
    result = csv('zoho-bills', built.csv, built.count)
  } else if (kind === 'zoho-vendor-payments') {
    const built = zohoVendorPayments(await paymentsOf(), finance.ledgerMap)
    warnings.push(...built.missing.map(item => `Not exported, mapping missing: ${item}`))
    result = csv('zoho-vendor-payments', built.csv, built.count)
  } else if (kind === 'gst-output') {
    const all = (await receiptRows()).filter(item => !item.data.opening && item.data.tax)
    const rows: RegReceipt[] = all.filter(item => item.data.status === 'active' || item.data.status === 'cancelled').map(item => ({ id: text(item.data.number, 80) || item.id, date: text(item.data.receivedOn, 10), ...(item.data.status === 'cancelled' && istDateOf(item.data.cancelledAt) ? { cancelledOn: istDateOf(item.data.cancelledAt) } : {}), tax: partsOf(item.data.tax) }))
    const register = gstOutput(rows, period)
    left((await receiptRows()).filter(item => !item.data.opening && !item.data.tax && inPeriod(text(item.data.receivedOn, 10), period)).length, 'receipt(s) with no GST record')
    result = csv('gst-output', gstCsv(register), register.rows.length)
  } else if (kind === 'gst-input') {
    const names = await vendorNames((await billRows()).map(item => text(item.data.vendorId, 200)))
    const rows: RegBill[] = (await billRows()).map(item => ({ id: text(item.data.number, 80) || item.id, date: text(item.data.billDate, 10), vendor: names.get(text(item.data.vendorId, 200)) || '', gst: { ...partsOf({ ...((item.data.tax ?? {}) as Row), taxable: item.data.taxablePaise }) } }))
    const register = gstInput(rows, period)
    result = csv('gst-input', gstCsv(register), register.rows.length)
  } else if (kind === 'tds-payable') {
    const bills: RegBill[] = (await billRows()).map(item => ({ id: text(item.data.number, 80) || item.id, date: text(item.data.billDate, 10), tdsSection: text(item.data.tdsSection, 40), tdsPaise: num(item.data.tdsPaise) }))
    const payouts: RegPayout[] = (await entityDocs(db, 'crm_commission_payouts', entity.id)).filter(item => item.data.status === 'paid').map(item => ({ id: text(item.data.number, 80) || item.id, date: text(item.data.paidOn, 10), tdsSection: text(item.data.tdsSection, 40), tdsPaise: num(item.data.tdsPaise) }))
    const rows = tdsPayable(bills, payouts, period)
    result = csv('tds-payable', tdsCsv(rows), rows.length)
  } else if (kind === 'tds-receivable') {
    const rows: TdsReceipt[] = (await receiptRows()).filter(item => item.data.status === 'active' && item.data.mode === TDS_MODE).map(item => ({ id: text(item.data.number, 80) || item.id, date: text(item.data.receivedOn, 10), tdsPaise: num(item.data.amountPaise), challan: text(item.data.reference, 100), is26QB: true }))
    const register = tdsReceivable(rows, period)
    result = csv('tds-receivable', csvText(['Date', 'Ref', 'Challan', 'TDS'], [...register.rows.map(row => [row.date, row.id, row.challan ?? '', formatRupees(row.tdsPaise)]), ['Total', '', '', formatRupees(register.totalPaise)]]), register.rows.length)
  } else {
    const bills = (await billRows()).filter(item => text(item.data.billDate, 10) <= period.to)
    const stored: StoredBill[] = bills.map(item => ({ id: item.id, vendorId: text(item.data.vendorId, 200), dueOn: text(item.data.dueOn, 10), netPayablePaise: num(item.data.netPayablePaise), paidPaise: num(item.data.paidPaise), status: text(item.data.status, 30) }))
    const ageing = payablesAgeing(stored, period.to)
    const names = await vendorNames(ageing.byVendor.map(item => item.vendorId))
    const labels = ageing.buckets.map(bucket => bucket.label)
    const rows = ageing.byVendor.map(item => {
      const overdue = item.buckets.reduce((sum, bucket) => sum + bucket.total, 0)
      return [names.get(item.vendorId) || item.vendorId, formatRupees(item.outstandingPaise - overdue), ...item.buckets.map(bucket => formatRupees(bucket.total)), formatRupees(item.outstandingPaise)]
    })
    result = csv('payables-ageing', csvText(['Vendor', 'Not yet due', ...labels.map(label => `${label} days overdue`), 'Outstanding'], rows), rows.length)
  }

  await db.collection('finance_exports').doc().set({ kind, entityId: entity.id, from: period.from, to: period.to, count: result.count, warnings: warnings.length, by: actor.email, at: FieldValue.serverTimestamp() })
  return { filename: result.filename, mime: result.mime, content: result.content, warnings }
})
