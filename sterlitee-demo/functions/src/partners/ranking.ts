// Partner ranking and dashboard for a range of months. Leads, visits and bookings are the marketing report's own cohort
// figures (buildReport), grouped by verified partner; commission is dated by when it accrued, as partner statements are.
import '../options'
import { getFirestore, type QuerySnapshot } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { sanitizeLists } from '../crm/listsLib'
import { requireFinance } from '../finance/financeAccess'
import { buildReport, monthsBetween, sanitizeMarketing } from '../marketing/mktLib'
import { crmDoc, loadReportInput, monthOf, text } from '../marketing/store'
import { isPartner } from './customerLib'
import { nameKey, partnerIdOf, unrecordedPending, verifiedPartner } from './verifiedLib'

type Row = Record<string, unknown>
type Figures = { leads: number; visits: number; bookings: number; commissionPaise: number }

const rows = (snap: QuerySnapshot) => snap.docs.map(doc => ({ ...doc.data(), id: doc.id }) as Row & { id: string })

// Request: { from: 'YYYY-MM', to: 'YYYY-MM', projectId? }.
export const partnerRanking = onCall({ timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  await requireFinance(db, request, 'commission')
  const data = (request.data ?? {}) as Row
  const from = monthOf(data.from)
  const to = monthOf(data.to)
  if (to < from || monthsBetween(from, to).length > 24) throw new HttpsError('invalid-argument', 'Choose a range of 1 to 24 months')
  const projectId = text(data.projectId)
  const doc = await crmDoc(db)
  const list = sanitizeLists(doc.lists).channelPartners
  const [input, records, registry, commissions] = await Promise.all([
    loadReportInput(db, doc, sanitizeMarketing(doc.marketing), from, to, projectId),
    db.collection('lead_partners').get(),
    db.collection('crm_partners').where('kind', '==', 'cp').get(),
    db.collection('crm_commissions').where('accruedOn', '>=', `${from}-01`).where('accruedOn', '<=', `${to}-31`).get(),
  ])
  const unrecorded = await unrecordedPending(db, doc)
  const partners = rows(registry)
  const record = new Map(rows(records).map(row => [row.id, row]))
  const names = new Map<string, string>()
  // One key for a partner however a record names it: registry id, list id, name, or unlisted text in any case.
  const keyOf = (value: string): string => {
    if (!value) return ''
    const listed = partnerIdOf(value, list)
    const known = partners.find(partner => isPartner(listed, partner.id, partner))
    const key = known?.id ?? nameKey(listed)
    if (!names.has(key)) names.set(key, String(known?.name ?? list.find(item => item.id === listed)?.label ?? listed))
    return key
  }

  // Only partner leads go in, with the partner standing in for the source, so the report's grouping does the counting.
  const leads = input.leads.flatMap(lead => {
    const key = keyOf(verifiedPartner(lead, record.get(String(lead.id)), list, unrecorded))
    return key ? [{ ...lead, firstSource: key }] : []
  })
  const report = buildReport({ ...input, leads, spend: [], synced: {} })

  // CF- rows only carry a balance from one payout to the next, so they are not commission earned.
  const earned = rows(commissions)
    .filter(row => row.archived !== true && row.status !== 'reversed' && !row.id.startsWith('CF-') && (!projectId || row.projectId === projectId))
    .map(row => ({ key: keyOf(String(row.partnerId ?? '')), month: String(row.accruedOn).slice(0, 7), paise: (row.kind === 'clawback' ? -1 : 1) * (Number(row.accruedPaise) || 0) }))
  const commissionOf = (match: (row: (typeof earned)[number]) => boolean) => earned.filter(match).reduce((sum, row) => sum + row.paise, 0)
  const figures = (counts: { leads: number; visits: number; bookings: number } | undefined, commissionPaise: number): Figures =>
    ({ leads: counts?.leads ?? 0, visits: counts?.visits ?? 0, bookings: counts?.bookings ?? 0, commissionPaise })

  const counted = new Map(report.sources.map(row => [row.source, row]))
  const keys = new Set([...counted.keys(), ...earned.map(row => row.key).filter(Boolean)])
  return {
    totals: figures(report.totals, commissionOf(() => true)),
    months: report.months.map(month => ({ month: month.month, ...figures(month, commissionOf(row => row.month === month.month)) })),
    partners: [...keys]
      .map(key => ({ partnerId: key, name: names.get(key)!, ...figures(counted.get(key), commissionOf(row => row.key === key)) }))
      .sort((a, b) => b.bookings - a.bookings || b.visits - a.visits || b.leads - a.leads || b.commissionPaise - a.commissionPaise || a.name.localeCompare(b.name)),
  }
})
