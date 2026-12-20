// Tally Prime voucher XML. Pure; amounts are integer paise written as rupees with 2 decimals; dates are IST 'YYYY-MM-DD'.
// A voucher with an unmapped ledger is left out and listed in missing[]; ledger names are never guessed.
import type { LedgerMap } from './financeSettingsLib'

export type ExportReceipt = { id: string; date: string; party: string; amountPaise: number; mode: string; gstPaise?: number; ref?: string }
export type ExportBill = { id: string; date: string; dueDate?: string; vendor: string; headId: string; taxablePaise: number; gstPaise?: number; tdsSection?: string; tdsPaise?: number }
export type ExportPayment = { id: string; date: string; vendor: string; amountPaise: number; mode: string; ref?: string }
export type ExportRefund = { id: string; date: string; customer: string; amountPaise: number; mode: string }
export type TallyInput = { company?: string; receipts?: ExportReceipt[]; bills?: ExportBill[]; payments?: ExportPayment[]; refunds?: ExportRefund[] }
export type TallyResult = { xml: string; missing: string[]; count: number }

type Line = { ledger: string; paise: number } // positive = credit, negative = debit

export const ledgerFromPattern = (pattern: string, name: string): string => (pattern ? pattern.replace('{name}', () => name) : '')
export const tallyRupees = (paise: number): string => `${paise < 0 ? '-' : ''}${Math.floor(Math.abs(paise) / 100)}.${String(Math.abs(paise) % 100).padStart(2, '0')}`
// Own-key, string-only lookup so keys like 'constructor' never resolve to a prototype member.
export const lookup = (rec: Record<string, string> | undefined, key: string | undefined): string | undefined =>
  rec && key !== undefined && Object.prototype.hasOwnProperty.call(rec, key) && typeof rec[key] === 'string' ? rec[key] : undefined
export const tallyDate = (d: string): string => d.replace(/-/g, '')

export const escapeXml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')

export const need = (n: number | undefined, what: string): number => {
  if (n === undefined) return 0
  if (!Number.isInteger(n) || n < 0) throw new Error(`${what} must be a non-negative integer`)
  return n
}

function voucher(type: string, id: string, date: string, narration: string, lines: Line[]): string {
  if (lines.reduce((s, l) => s + l.paise, 0) !== 0) throw new Error(`voucher ${id} is not balanced`)
  const entries = lines.filter((l) => l.paise !== 0).map((l) => {
    const debit = l.paise < 0
    // Tally: debit = ISDEEMPOSITIVE Yes with a negative amount.
    return `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${escapeXml(l.ledger)}</LEDGERNAME><ISDEEMPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMPOSITIVE><AMOUNT>${tallyRupees(l.paise)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
  })
  return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${type}" ACTION="Create"><DATE>${tallyDate(date)}</DATE><VOUCHERTYPENAME>${type}</VOUCHERTYPENAME><VOUCHERNUMBER>${escapeXml(id)}</VOUCHERNUMBER><NARRATION>${escapeXml(narration)}</NARRATION>${entries.join('')}</VOUCHER></TALLYMESSAGE>`
}

export function buildTallyXml(input: TallyInput, map: LedgerMap): TallyResult {
  const missing: string[] = []
  const out: string[] = []
  // Returns the ledger name or records it as missing and returns ''.
  const pick = (id: string, name: string | undefined, what: string): string => {
    if (name) return name
    missing.push(`${id}: ${what}`)
    return ''
  }

  for (const r of input.receipts ?? []) {
    const gst = need(r.gstPaise, 'gstPaise'), amount = need(r.amountPaise, 'amountPaise')
    if (gst > amount) throw new Error(`receipt ${r.id}: GST exceeds the amount`)
    const bank = pick(r.id, lookup(map.bankByMode, r.mode), `bank ledger for mode ${r.mode}`)
    const customer = pick(r.id, ledgerFromPattern(map.customerPattern, r.party), 'customer ledger')
    const gstLedger = gst ? pick(r.id, map.gstOutput, 'output GST ledger') : 'x'
    if (!bank || !customer || !gstLedger) continue
    out.push(voucher('Receipt', r.id, r.date, `Receipt ${r.ref ?? r.id} from ${r.party}`, [
      { ledger: bank, paise: -amount }, { ledger: customer, paise: amount - gst }, ...(gst ? [{ ledger: gstLedger, paise: gst }] : []),
    ]))
  }

  for (const b of input.bills ?? []) {
    const taxable = need(b.taxablePaise, 'taxablePaise'), gst = need(b.gstPaise, 'gstPaise'), tds = need(b.tdsPaise, 'tdsPaise')
    const expense = pick(b.id, lookup(map.expenseByHead, b.headId), `expense ledger for head ${b.headId}`)
    const vendor = pick(b.id, ledgerFromPattern(map.vendorPattern, b.vendor), 'vendor ledger')
    const gstLedger = gst ? pick(b.id, map.gstInput, 'input GST ledger') : 'x'
    const tdsLedger = tds ? pick(b.id, lookup(map.tdsPayable, b.tdsSection ?? ''), `TDS payable ledger for ${b.tdsSection ?? 'no section'}`) : 'x'
    if (!expense || !vendor || !gstLedger || !tdsLedger) continue
    if (tds > taxable + gst) throw new Error(`bill ${b.id}: TDS exceeds the bill`)
    out.push(voucher('Purchase', b.id, b.date, `Bill ${b.id} from ${b.vendor}`, [
      { ledger: expense, paise: -taxable }, ...(gst ? [{ ledger: gstLedger, paise: -gst }] : []),
      { ledger: vendor, paise: taxable + gst - tds }, ...(tds ? [{ ledger: tdsLedger, paise: tds }] : []),
    ]))
  }

  for (const p of input.payments ?? []) {
    const amount = need(p.amountPaise, 'amountPaise')
    const bank = pick(p.id, lookup(map.bankByMode, p.mode), `bank ledger for mode ${p.mode}`)
    const vendor = pick(p.id, ledgerFromPattern(map.vendorPattern, p.vendor), 'vendor ledger')
    if (!bank || !vendor) continue
    out.push(voucher('Payment', p.id, p.date, `Payment ${p.ref ?? p.id} to ${p.vendor}`, [{ ledger: vendor, paise: -amount }, { ledger: bank, paise: amount }]))
  }

  for (const f of input.refunds ?? []) {
    const amount = need(f.amountPaise, 'amountPaise')
    const bank = pick(f.id, lookup(map.bankByMode, f.mode), `bank ledger for mode ${f.mode}`)
    const refunds = pick(f.id, map.refunds, 'refunds ledger')
    if (!bank || !refunds) continue
    out.push(voucher('Payment', f.id, f.date, `Refund ${f.id} to ${f.customer}`, [{ ledger: refunds, paise: -amount }, { ledger: bank, paise: amount }]))
  }

  const company = input.company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(input.company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : ''
  const xml = `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>${company}</REQUESTDESC><REQUESTDATA>${out.join('')}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`
  return { xml, missing, count: out.length }
}
