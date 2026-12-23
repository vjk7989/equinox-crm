// Server totals for the command centre (R6.1). Every block holds only what the caller's role and team scope may already read.
import '../options'
import { withoutLapsed } from '../crm/demandLib'
import { createHash } from 'node:crypto'
import { getFirestore, type Firestore, type Query } from 'firebase-admin/firestore'
import { onCall } from 'firebase-functions/v2/https'
import { isArchivedLead } from '../archived'
import { ledgerRowOf } from '../crm/approvalsLib'
import type { ForecastRow } from '../crm/collectionForecastLib'
import { sanitizeFinance } from '../crm/financeSettingsLib'
import { isFinalLeadFor } from '../crm/finalStatuses'
import { idsWhere, sanitizeLists } from '../crm/listsLib'
import { CLOSED_TASK_STATUSES, startMs } from '../crm/notifyLib'
import { outstandingPaise } from '../crm/receiptLib'
import { computeKpis, sanitizeDashboard } from '../crm/summaryLib'
import { grossLedger, ruleOfRow } from '../crm/taxSnapshot'
import { buildReport } from '../marketing/mktLib'
import { assertMarketing, loadReportInput, type LoadedRows } from '../marketing/store'
import { mayRunAdSync } from '../metaAdsLib'
import { requireActor, type Actor } from '../hr/auth'
import { accessOf } from './access'
import { addDays, collectionTotals, DAY_MS, istDate, msOf, peopleTotals, salesTotals, sanitizeCommand, type Block } from './commandLib'

type Row = Record<string, unknown> & { id: string }
type Doc = Record<string, unknown>

// The most one query reads; a total built from a full page is reported as capped.
export const READ_CAP = 20000

// `only` is for a scheduled report: those blocks, always computed afresh.
export async function buildSummary(db: Firestore, actor: Actor, now = new Date(), only?: Block[]) {
  const doc = ((await db.doc('shared_documents/crm_settings').get()).data()?.doc ?? {}) as Doc
  const settings = sanitizeCommand(doc.command)
  const permissions = (doc.permissions ?? {}) as { marketingRoles?: unknown }
  const { email, role, isAdmin } = actor
  const today = istDate(now.getTime())

  const { crmReader, ownOnly, teamOnly, staffP4, paymentScope, receiptScope } = await accessOf(db, actor, doc)
  const marketing = mayRunAdSync(role, permissions)

  const may = (block: Block) => (!only || only.includes(block)) && (isAdmin || settings.blocks[block].includes(role))
  const show = {
    sales: may('sales') && crmReader,
    collections: may('collections') && paymentScope !== 'none',
    marketing: may('marketing') && marketing,
    people: may('people') && crmReader,
    exceptions: may('exceptions'),
  }

  // Every setting the totals are worked out from, so a change shows at once.
  const leadSettings = (await db.doc('shared_documents/lead_settings').get()).data()
  const inputs = createHash('sha1').update(JSON.stringify([doc.lists, doc.finance, doc.marketing, doc.waBot, leadSettings])).digest('hex')
  const key = JSON.stringify([today, role, settings, show, crmReader, ownOnly, teamOnly, paymentScope, receiptScope, inputs])
  const cacheRef = db.doc(`command_summary/${email}`)
  const cached = (await cacheRef.get()).data()
  if (!only && cached?.key === key && now.getTime() - Number(cached.at) < settings.cacheMinutes * 60000) return cached.data as Record<string, unknown>

  let capped = false
  const read = async (query: Query): Promise<Row[]> => {
    const found = await query.limit(READ_CAP).get()
    if (found.docs.length >= READ_CAP) capped = true
    return found.docs.map(row => ({ ...row.data(), id: row.id }))
  }
  // Each collection is read at most once, and only when a shown block needs it.
  const once = <T>(load: () => Promise<T>) => {
    let held: Promise<T> | undefined
    return () => (held ??= load())
  }
  // Scoped queries filter on one field only, so none needs a composite index.
  const crmRows = (name: string, unscoped: Query = db.collection(name)) =>
    !crmReader ? Promise.resolve([] as Row[])
      : read(ownOnly ? db.collection(name).where('execEmail', '==', email) : teamOnly ? db.collection(name).where('visibleTo', 'array-contains', email) : unscoped)

  const lists = sanitizeLists(doc.lists)
  const leads = once(() => crmRows('crm_leads'))
  const deals = once(() => crmRows('crm_deals'))
  const cancelled = once(() => read(db.collection('crm_bookings').where('status', '==', 'cancelled')))
  const bookings = once(async () => {
    const [made, gone] = await Promise.all([deals(), cancelled()])
    const off = new Set(gone.map(booking => booking.id.replace(/^B-/, '')))
    const dated = made.map(deal => ({ ...deal, created: istDate(msOf(deal.created)) && new Date(msOf(deal.created)).toISOString() }))
    return (computeKpis({ leads: [], deals: dated, inventory: [], visits: [] }, lists, sanitizeDashboard(doc.dashboard), now, 'Asia/Kolkata').bookings as Row[])
      .filter(deal => !off.has(deal.id) && !['lost', 'cancelled'].includes(String(deal.status ?? '').trim().toLowerCase()))
  })
  const visits = once(() => crmRows('crm_visits'))
  // Open is anything not closed, admin-added statuses included; an archived lead's tasks are hidden, as on the Tasks page.
  const openTasks = once(async () => {
    const [tasks, archived] = await Promise.all([
      crmRows('crm_tasks', db.collection('crm_tasks').where('status', 'not-in', CLOSED_TASK_STATUSES)),
      read(db.collection('crm_leads').where('archived', 'in', [true, 1])),
    ])
    const hidden = new Set(archived.map(lead => lead.id))
    return tasks.filter(task => typeof task.status === 'string' && !CLOSED_TASK_STATUSES.includes(task.status)
      && task.archived !== true && task.archived !== 1 && !hidden.has(String(task.leadId)))
  })
  const overdueTasks = async () => (await openTasks()).filter(task => startMs(task.start) < now.getTime() - settings.taskOverdueDays * DAY_MS)

  const due = once(async (): Promise<ForecastRow[]> => {
    if (paymentScope === 'none') return []
    const payments = db.collection('crm_payments')
    const [all, certs, off, archived] = await Promise.all([read(paymentScope === 'own' ? payments.where('execEmail', '==', email) : payments), read(db.collection('milestone_certs')),
      cancelled(), read(db.collection('crm_bookings').where('archived', '==', true))])
    const rows = withoutLapsed(all, [...off, ...archived])
    const certified = new Set(certs.map(cert => `${cert.projectId}_${cert.rowKey}`))
    const tax = sanitizeFinance(doc.finance)
    const taxable = lists.chargeTypes.filter(item => item.taxable).map(item => item.id)
    return rows.filter(row => row.archived !== true).map(row => ({
      id: row.id,
      dueOn: typeof row.due === 'string' ? row.due.slice(0, 10) : '',
      // What the buyer still owes, GST included, as on the receivables page.
      balancePaise: outstandingPaise(grossLedger([ledgerRowOf(row.id, row)], new Map([[row.id, ruleOfRow(row, tax, taxable)]]))[0]),
      needsCertification: row.needsCertification === true,
      certified: certified.has(`${row.projectId}_${row.rowKey}`),
      ownerEmail: typeof row.execEmail === 'string' ? row.execEmail : '',
    }))
  })

  const collections = async () => {
    const receipts = db.collection('crm_receipts')
    const longest = settings.windows[settings.windows.length - 1]
    const rows = receiptScope === 'none' ? []
      : await read(receiptScope === 'own' ? receipts.where('execEmail', '==', email) : receipts.where('receivedOn', '>=', addDays(today, 1 - longest)))
    return collectionTotals(await due(), rows, today, settings.windows)
  }

  // Whole months, because spend is recorded by month. The same report as the marketing page.
  const marketingTotals = async () => {
    const longest = settings.windows[settings.windows.length - 1]
    const marketingSettings = assertMarketing(actor, doc)
    // The report covers every record, so rows are shared only when this caller's are the whole, uncut collections.
    let loaded: LoadedRows | undefined
    if (crmReader && !ownOnly && !teamOnly) {
      const [allLeads, allDeals, allVisits, off] = await Promise.all([leads(), deals(), visits(), cancelled()])
      if ([allLeads, allDeals, allVisits, off].every(list => list.length < READ_CAP)) loaded = { leads: allLeads, deals: allDeals, visits: allVisits, cancelled: off }
    }
    const report = buildReport(await loadReportInput(db, doc, marketingSettings, addDays(today, 1 - longest).slice(0, 7), today.slice(0, 7), '', loaded))
    return { totals: report.totals, months: report.months }
  }

  const people = async () => {
    const [made, seen, open, late, employees] = await Promise.all([bookings(), visits(), openTasks(), overdueTasks(), read(db.collection('hr_employees'))])
    const days = settings.windows[0]
    return {
      days,
      headcount: employees.filter(person => person.status !== 'exited' && person.archived !== true).length,
      rows: peopleTotals({ bookings: made, visits: seen, openTasks: open, overdueTasks: late }, idsWhere(lists.visitStatuses, item => item.state === 'done'), today, days),
    }
  }

  const exceptions = async () => {
    const out: { id: string; count: number; paise?: number }[] = []
    if (paymentScope !== 'none') {
      const late = (await due()).filter(row => row.balancePaise > 0 && row.dueOn && row.dueOn < addDays(today, -settings.overdueDays))
      out.push({ id: 'overdue-collections', count: late.length, paise: late.reduce((sum, row) => sum + row.balancePaise, 0) })
    }
    if (crmReader) {
      const [found, tasks] = await Promise.all([leads(), overdueTasks()])
      const isFinal = isFinalLeadFor(leadSettings)
      const live = found.filter(lead => !isArchivedLead(lead) && !isFinal(lead))
      const quietSince = now.getTime() - settings.staleLeadDays * DAY_MS
      out.push({ id: 'overdue-tasks', count: tasks.length })
      out.push({ id: 'stale-leads', count: live.filter(lead => msOf(lead.lastContactAt ?? lead.created) < quietSince).length })
      out.push({ id: 'unassigned-leads', count: live.filter(lead => !lead.execEmail).length })
    }
    // Who may see an approval: its requester, its approvers and admin.
    const pending = await read(db.collection('approvals').where('status', '==', 'pending'))
    const waiting = pending.filter(item => isAdmin || item.requestedBy === email
      || ((item.approverEmails ?? []) as string[]).includes(email) || ((item.approverRoles ?? []) as string[]).includes(role))
    out.push({ id: 'waiting-approvals', count: waiting.filter(item => msOf((item.log as { at?: unknown }[] | undefined)?.[0]?.at) < now.getTime() - settings.approvalDays * DAY_MS).length })
    return out
  }

  const [sales, money, market, team, problems] = await Promise.all([
    show.sales ? bookings().then(made => salesTotals(made, today, settings.windows)) : undefined,
    show.collections ? collections() : undefined,
    show.marketing ? marketingTotals() : undefined,
    show.people ? people() : undefined,
    show.exceptions ? exceptions() : undefined,
  ])
  const data = Object.fromEntries(Object.entries({
    generatedAt: now.toISOString(), today, capped, sales, collections: money, marketing: market, people: team, exceptions: problems,
  }).filter(([, value]) => value !== undefined))
  // Firestore refuses undefined, which a JSON round trip drops.
  if (!only) await cacheRef.set({ key, at: now.getTime(), data: JSON.parse(JSON.stringify(data)) })
  return data
}

export const commandSummary = onCall({ timeoutSeconds: 120, memory: '512MiB', maxInstances: 5 }, async request => {
  const db = getFirestore()
  return buildSummary(db, await requireActor(db, request))
})
