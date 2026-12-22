// M20: stamps visibleTo (executive + reporting manager) on existing leads, deals, visits and tasks, so team-only roles can see them.
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs). Deploy the team scope triggers first.
import { pathToFileURL } from 'node:url'
import { createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm20-visible-to'
const COLLECTIONS = ['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks']
const clean = value => (typeof value === 'string' ? value.trim().toLowerCase() : '')

// As managerOf in functions/src/crm/teamScopeLib.ts: exited records count only when the person has no other.
function managerIn(records = []) {
  const active = records.filter(record => record.status !== 'exited')
  return (active.length ? active : records).map(record => clean(record.managerEmail)).find(Boolean) ?? ''
}

/** Pure. rows: { collection: [{ id, data, updateTime? }] }. Rows already stamped correctly are skipped. */
export function buildPlan({ employees, rows }) {
  const people = new Map()
  for (const { data } of employees) {
    const email = clean(data.email)
    if (email) people.set(email, [...(people.get(email) ?? []), data])
  }
  const writes = []
  const report = { stamped: {}, noExecutive: 0 }
  for (const [collection, list] of Object.entries(rows)) {
    report.stamped[collection] = 0
    for (const { id, data, updateTime } of list) {
      const exec = clean(data.execEmail)
      if (!exec) report.noExecutive += 1
      // Such a row is stamped here, but its executive's own-only queries (lower-case email) never match it.
      if (typeof data.execEmail === 'string' && data.execEmail !== data.execEmail.toLowerCase()) report.mixedCaseExecutive = (report.mixedCaseExecutive ?? 0) + 1
      const visibleTo = [...new Set([exec, exec ? managerIn(people.get(exec)) : ''].filter(Boolean))]
      if (JSON.stringify(data.visibleTo) === JSON.stringify(visibleTo)) continue
      report.stamped[collection] += 1
      writes.push({
        update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${collection}/${id}`, fields: toFields({ visibleTo }) },
        updateMask: { fieldPaths: ['visibleTo'] },
        // Refuses a row changed or deleted since it was read.
        currentDocument: updateTime ? { updateTime } : { exists: true },
      })
    }
  }
  return { report, writes }
}

const ATTEMPTS = 5
const isStale = error => / -> (404|409) |FAILED_PRECONDITION/.test(error.message)

async function plan(client) {
  const employees = await client.list('hr_employees', ['email', 'managerEmail', 'status'])
  const rows = {}
  for (const collection of COLLECTIONS) rows[collection] = await client.list(collection, ['execEmail', 'visibleTo'])
  return buildPlan({ employees, rows })
}

// A refused batch writes nothing and no marker, so plan again from what is there now.
async function migrate(argv) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await runMigration(ID, argv, plan, { client: createClient() })
    } catch (error) {
      if (attempt === ATTEMPTS || !isStale(error)) throw error
    }
  }
}

async function main(argv) {
  const result = await migrate(argv)
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`stamped: ${JSON.stringify(report.stamped)}, no executive: ${report.noExecutive}, mixed-case executive: ${report.mixedCaseExecutive ?? 0}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
