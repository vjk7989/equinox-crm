// Pulls past Meta lead-ad leads for one form and pushes them through the same intake as the webhook.
// Dry run by default; --apply writes. Safe to re-run: each lead is deduped by its Meta lead id.
// Needs `npm --prefix functions run build` first, Application Default Credentials, and META_PAGE_TOKEN in the environment.
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const USAGE = 'Usage: META_PAGE_TOKEN=... node scripts/migrate/meta-backfill.mjs --form=<id> --since=<YYYY-MM-DD> [--apply]'

function parseArgs(argv) {
  const args = { form: '', since: '', apply: false }
  for (const arg of argv) {
    if (arg === '--apply') args.apply = true
    else if (arg.startsWith('--form=')) args.form = arg.slice(7)
    else if (arg.startsWith('--since=')) args.since = arg.slice(8)
    else throw new Error(`Unknown option ${arg}\n${USAGE}`)
  }
  if (!/^\d+$/.test(args.form) || !/^\d{4}-\d{2}-\d{2}$/.test(args.since) || Number.isNaN(Date.parse(args.since))) throw new Error(USAGE)
  return args
}

// The built lib is the single source for paging, the Graph version and token scrubbing.
const lib = () => require('../../functions/lib/metaLib.js')
const scrub = (message, token) => {
  try { return lib().scrubToken(String(message), token) } catch { return String(message).split(token).join('***') }
}
const describeError = error => (error?.status ? `Graph API ${error.status}: ${error.message}` : error instanceof Error ? error.message : error)

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const token = process.env.META_PAGE_TOKEN
  if (!token) throw new Error('Set META_PAGE_TOKEN in the environment (never on the command line)')
  const sinceSeconds = Math.floor(Date.parse(args.since + 'T00:00:00+05:30') / 1000)
  let db, settings
  if (args.apply) {
    const { initializeApp, applicationDefault } = require('firebase-admin/app')
    const { getFirestore } = require('firebase-admin/firestore')
    initializeApp({ credential: applicationDefault(), projectId: 'regal-park-crm' })
    db = getFirestore()
    const processing = require('../../functions/lib/metaProcess.js')
    settings = await processing.loadMetaSettings(db)
    if (!settings.meta.enabled && settings.meta.pausedBehaviour === 'refuse') throw new Error('Meta intake is paused in CRM settings; nothing written')
  }
  const { backfillForm } = require('../../functions/lib/metaBackfill.js')
  const counts = { seen: 0, created: 0, duplicate: 0, skipped: 0, failed: 0 }
  let cursor
  do {
    const result = await backfillForm(db, settings, { formId: args.form, sinceSeconds, token, dryRun: !args.apply, cursor })
    for (const key of Object.keys(counts)) counts[key] += result[key]
    cursor = result.cursor
  } while (cursor)
  console.log(args.apply ? 'Applied' : 'Dry run (add --apply to write)', JSON.stringify(args.apply ? counts : { seen: counts.seen }))
}

main().catch(error => {
  console.error(scrub(describeError(error), process.env.META_PAGE_TOKEN ?? '\u0000'))
  process.exit(1)
})
