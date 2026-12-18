// M5: gives history a visit and a follow-up. Leads already in fresh-visit-done / revisit-done with no visit get one Completed
// legacy visit (the triggers skip legacy rows); leads in a status with a follow-up and no open task get one due today 11:00 IST.
// Dry-run by default. Needs the compiled functions code for the visit-status list: npm --prefix functions run build.
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createClient, runMigration, setWrite } from './lib.mjs'

export const ID = 'm5-backfill'
const VISIT_DONE_STATUSES = ['sm-fresh-visit-done', 'sm-revisit-done']
const IST_MS = 5.5 * 3600000
const text = value => (typeof value === 'string' ? value.trim() : '')
const lower = value => text(value).toLowerCase()
const isOpenTask = row => row.status === 'Open' || row.status === undefined || row.status === null

// 11:00 IST on the IST calendar day of `now`.
export const todayEleven = now => new Date(`${new Date(now.getTime() + IST_MS).toISOString().slice(0, 10)}T11:00:00+05:30`)

// When the lead entered its current status: the latest status entry on its timeline that moved it there, else its created date.
export function statusSetAt(lead, activities) {
  const moves = activities.filter(a => a.data.kind === 'status' && a.data.meta?.to === lead.data.status && text(a.data.at)).map(a => a.data.at).sort()
  return moves.at(-1) ?? text(lead.data.created) ?? ''
}

/**
 * Pure planner. data = { leads, visits, tasks, activities } as {id, data}; leadSettings = statuses array from lead_settings;
 * doneVisitStatus = the visit status id whose state is 'done'.
 */
export function buildPlan(data, { leadSettings, doneVisitStatus, now = new Date() }) {
  const rules = new Map(leadSettings.map(status => [status.id, status]))
  const report = { visits: [], tasks: [], skipped: { final: 0, hasVisit: 0, hasOpenTask: 0, noDate: [] } }
  const writes = []
  const visitLeads = new Set(data.visits.map(visit => text(visit.data.leadId)))
  const openTaskLeads = new Set(data.tasks.filter(task => isOpenTask(task.data)).map(task => text(task.data.leadId)))
  const taskIds = new Set(data.tasks.map(task => task.id))
  const activitiesByLead = new Map()
  for (const activity of data.activities) activitiesByLead.set(activity.data.lead_id, [...(activitiesByLead.get(activity.data.lead_id) ?? []), activity])
  const due = todayEleven(now)

  for (const lead of data.leads) {
    const status = text(lead.data.status)
    const rule = rules.get(status)
    if (rule?.isFinal) { report.skipped.final += 1; continue }
    const base = { leadId: lead.id, lead: text(lead.data.name), exec: text(lead.data.exec), execEmail: lower(lead.data.execEmail), project: text(lead.data.project) }

    if (VISIT_DONE_STATUSES.includes(status)) {
      if (visitLeads.has(lead.id)) report.skipped.hasVisit += 1
      else {
        const when = statusSetAt(lead, activitiesByLead.get(lead.id) ?? [])
        if (!when) report.skipped.noDate.push(lead.id)
        else {
          const id = `legacy-visit-${lead.id}`
          writes.push(setWrite(`crm_visits/${id}`, { id, ...base, when, status: doneVisitStatus, legacy: true, created: now, migratedAt: now }))
          report.visits.push({ id, leadId: lead.id, when, status: doneVisitStatus })
        }
      }
    }

    if (rule?.followUp) {
      const id = `fu-${lead.id}-${status}-backfill`
      if (openTaskLeads.has(lead.id)) report.skipped.hasOpenTask += 1
      else if (!taskIds.has(id)) {
        const kind = rule.followUp.kind
        writes.push(setWrite(`crm_tasks/${id}`, {
          id, title: `${kind === 'call' ? 'Call' : 'Follow up'}: ${base.lead}`.trim(), kind, ...base,
          start: due.toISOString(), end: new Date(due.getTime() + 30 * 60000).toISOString(), status: 'Open', notes: 'Follow-up added by the history backfill',
          backfilled: true, created: now, migratedAt: now,
        }))
        report.tasks.push({ id, leadId: lead.id, kind, due: due.toISOString() })
      }
    }
  }
  return { report, writes }
}

const load = client => Promise.all([
  client.list('crm_leads'), client.list('crm_visits'), client.list('crm_tasks'), client.list('lead_activities', ['lead_id', 'at', 'kind', 'meta']),
  client.get('shared_documents/lead_settings'), client.get('shared_documents/crm_settings'),
])

function doneVisitStatusOf(settings) {
  const require = createRequire(import.meta.url)
  const { sanitizeLists } = require(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'functions', 'lib', 'crm', 'listsLib.js'))
  const visitStatuses = sanitizeLists(settings?.doc?.lists).visitStatuses.filter(item => item.state === 'done')
  return (visitStatuses.find(item => item.id === 'Completed') ?? visitStatuses[0])?.id ?? 'Completed'
}

async function main(argv) {
  const result = await runMigration(ID, argv, async client => {
    const [leads, visits, tasks, activities, leadSettings, settings] = await load(client)
    return buildPlan({ leads, visits, tasks, activities }, { leadSettings: leadSettings?.doc?.statuses ?? [], doneVisitStatus: doneVisitStatusOf(settings) })
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`legacy visits: ${report.visits.length}, follow-up tasks: ${report.tasks.length}, skipped: ${JSON.stringify({ ...report.skipped, noDate: report.skipped.noDate.length })}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
