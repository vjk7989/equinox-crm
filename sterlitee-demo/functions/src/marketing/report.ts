import '../options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { requireActor } from '../hr/auth'
import { loadFinanceRoles } from '../finance/financeAccess'
import { buildReport, isSpendingBill, monthSpan, monthSpend } from './mktLib'
import { assertMarketing, crmDoc, loadReportInput, monthOf, text, type Row } from './store'

const rowsOf = async (query: { get: () => Promise<{ docs: { id: string; data: () => Row }[] }> }): Promise<Row[]> => (await query.get()).docs.map(doc => ({ ...doc.data(), id: doc.id }))
const pick = (row: Row, keys: string[]): Row => Object.fromEntries(['id', ...keys].map(key => [key, row[key]]))

// Bills the page may offer for linking: live ones only.
const linkableBills = async (db: Firestore): Promise<Row[]> => (await rowsOf(db.collection('crm_bills')))
  .filter(bill => isSpendingBill(bill.status))
  .map(bill => pick(bill, ['number', 'vendorBillNo', 'billDate', 'taxablePaise', 'projectId']))

// Request: { from: 'YYYY-MM', to: 'YYYY-MM', projectId? }. Computed on the server because marketing roles cannot read every lead, deal or partner.
// Also returns the records the page lists and edits, so it needs no read access of its own.
export const mktReport = onCall({ timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const doc = await crmDoc(db)
  const settings = assertMarketing(actor, doc)
  const data = (request.data ?? {}) as Row
  const from = monthOf(data.from)
  const to = monthOf(data.to)
  if (monthSpan(from, to) < 1 || monthSpan(from, to) > 24) throw new HttpsError('invalid-argument', 'Choose a range of 1 to 24 months')
  const mayLink = actor.role === 'admin' || (await loadFinanceRoles(db)).includes(actor.role)
  const [input, campaigns, spend, budgets, agencies, bills] = await Promise.all([
    loadReportInput(db, doc, settings, from, to, text(data.projectId)),
    rowsOf(db.collection('mkt_campaigns')),
    rowsOf(db.collection('mkt_spend').where('month', '>=', from).where('month', '<=', to)),
    rowsOf(db.collection('mkt_budgets').where('month', '>=', from).where('month', '<=', to)),
    rowsOf(db.collection('crm_partners').where('kind', '==', 'agency')),
    mayLink ? linkableBills(db) : Promise.resolve([]),
  ])
  const report = buildReport(input)
  const names = new Map(agencies.map(agency => [String(agency.id), String(agency.name ?? '')]))
  const live = new Set(await liveBillIds(db, spend))
  return {
    ...report,
    agencies: report.agencies.map(row => ({ ...row, name: row.agencyId ? names.get(row.agencyId) || row.agencyId : 'No agency' })),
    agencyOptions: agencies.filter(agency => agency.archived !== true).map(agency => ({ id: String(agency.id), name: String(agency.name ?? '') })),
    channelOptions: settings.channels,
    sourceGroups: settings.sourceGroups,
    campaigns: campaigns.filter(row => row.archived !== true).map(row => pick(row, ['name', 'channelId', 'projectId', 'agencyId', 'startDate', 'endDate', 'note', 'version'])),
    spendRows: spend.filter(row => row.archived !== true).map(row => ({
      ...pick(row, ['month', 'channelId', 'projectId', 'agencyId', 'campaignId', 'billId', 'paise', 'note', 'version']),
      billCancelled: !!row.billId && !live.has(String(row.billId)),
    })),
    // Spent is across all projects, whatever the report is filtered to: budgets are per channel.
    budgets: budgets.map(row => ({
      ...pick(row, ['month', 'channelId', 'paise', 'version']),
      spentPaise: monthSpend(String(row.month), input.spend, input.synced[String(row.month)], settings).byChannel.get(String(row.channelId)) ?? 0,
    })),
    bills,
    may: { setBudget: actor.role === 'admin', linkBill: mayLink },
  }
})

// The linked bills that still count.
async function liveBillIds(db: Firestore, spend: Row[]): Promise<string[]> {
  const ids = [...new Set(spend.map(row => String(row.billId ?? '')).filter(Boolean))]
  const found = await Promise.all(ids.map(async id => isSpendingBill((await db.doc(`crm_bills/${id}`).get()).data()?.status)))
  return ids.filter((_, index) => found[index])
}
