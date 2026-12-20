// Zoho Books import CSVs. Pure; amounts are rupees with 2 decimals; dates yyyy-MM-dd (IST).
// A row whose account or party mapping is missing is left out and listed in missing[].
import type { LedgerMap } from './financeSettingsLib'
import { csvText } from './registersLib'
import { lookup, need, tallyRupees, type ExportBill, type ExportPayment, type ExportReceipt } from './tallyExportLib'

export type ZohoResult = { csv: string; missing: string[]; count: number }

export function zohoCustomerPayments(receipts: ExportReceipt[], map: LedgerMap): ZohoResult {
  const missing: string[] = []
  const rows: string[][] = []
  for (const r of receipts) {
    const bank = lookup(map.bankByMode, r.mode)
    if (!bank) { missing.push(`${r.id}: bank ledger for mode ${r.mode}`); continue }
    rows.push([r.date, r.id, r.party, tallyRupees(need(r.amountPaise, 'amountPaise')), r.mode, bank, r.ref ?? ''])
  }
  return { csv: csvText(['Payment Date', 'Payment Number', 'Customer Name', 'Amount', 'Payment Mode', 'Deposit To', 'Reference#'], rows), missing, count: rows.length }
}

export function zohoBills(bills: ExportBill[], map: LedgerMap): ZohoResult {
  const missing: string[] = []
  const rows: string[][] = []
  for (const b of bills) {
    const account = lookup(map.expenseByHead, b.headId)
    if (!account) { missing.push(`${b.id}: expense ledger for head ${b.headId}`); continue }
    const taxable = need(b.taxablePaise, 'taxablePaise'), gst = need(b.gstPaise, 'gstPaise'), tds = need(b.tdsPaise, 'tdsPaise')
    rows.push([b.date, b.id, b.vendor, b.dueDate ?? b.date, account, tallyRupees(taxable), tallyRupees(gst), b.tdsSection ?? '', tallyRupees(tds), tallyRupees(taxable + gst)])
  }
  return { csv: csvText(['Bill Date', 'Bill#', 'Vendor Name', 'Due Date', 'Account', 'Taxable Amount', 'Tax Amount', 'TDS Section', 'TDS Amount', 'Total'], rows), missing, count: rows.length }
}

export function zohoVendorPayments(payments: ExportPayment[], map: LedgerMap): ZohoResult {
  const missing: string[] = []
  const rows: string[][] = []
  for (const p of payments) {
    const bank = lookup(map.bankByMode, p.mode)
    if (!bank) { missing.push(`${p.id}: bank ledger for mode ${p.mode}`); continue }
    rows.push([p.date, p.id, p.vendor, tallyRupees(need(p.amountPaise, 'amountPaise')), p.mode, bank, p.ref ?? ''])
  }
  return { csv: csvText(['Payment Date', 'Payment Number', 'Vendor Name', 'Amount', 'Payment Mode', 'Paid Through', 'Reference#'], rows), missing, count: rows.length }
}
