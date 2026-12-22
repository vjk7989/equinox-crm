// Shared harness for scripts/migrate/<id>.mjs. Dry-run is the default; --apply needs a verified backup.
// Auth is REST + `gcloud auth print-access-token` (ADC is not relied on). Never run from CI.
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PROJECT_ID = 'regal-park-crm'
export const MAX_BATCH = 400
const REPORT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'reports')
const BASE = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`

export function parseArgs(argv) {
  const args = { apply: false, dryRun: true, force: false, backup: '', help: false }
  for (const arg of argv) {
    if (arg === '--apply') { args.apply = true; args.dryRun = false }
    else if (arg === '--force') args.force = true
    else if (arg === '--help' || arg === '-h') args.help = true
    else if (arg.startsWith('--backup=')) args.backup = arg.slice('--backup='.length)
    else throw new Error(`Unknown option ${arg}`)
  }
  if (args.apply && !/^gs:\/\/[^/\s]+\/\S+/.test(args.backup)) throw new Error('--apply requires --backup=gs://bucket/path')
  if (!args.apply && args.backup) throw new Error('--backup only makes sense with --apply')
  return args
}

const gcloud = args => execFileSync('gcloud', args, { encoding: 'utf8', shell: process.platform === 'win32' }).trim()

/** Refuses (throws) unless the backup path exists in Cloud Storage. */
export function verifyBackup(path, run = gcloud) {
  let out = ''
  try { out = run(['storage', 'ls', path]) } catch (error) { throw new Error(`Backup ${path} not found or unreadable: ${error.message}`) }
  if (!out) throw new Error(`Backup ${path} is empty or missing`)
}

export const accessToken = () => gcloud(['auth', 'print-access-token'])

export function reportPath(id, now = new Date()) {
  return join(REPORT_DIR, `${id}-${now.toISOString().replace(/[:.]/g, '-')}.json`)
}

export function writeReport(id, report, now = new Date()) {
  const file = reportPath(id, now)
  mkdirSync(REPORT_DIR, { recursive: true })
  writeFileSync(file, JSON.stringify(report, null, 2))
  return file
}

export function chunk(items, size = MAX_BATCH) {
  if (size < 1 || size > MAX_BATCH) throw new Error(`batch size must be 1..${MAX_BATCH}`)
  const out = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/**
 * Merges a seed (base) list with a shared_documents overlay { added, updated, removed } exactly like
 * src/data/records.ts: removed ids are dropped, updated patches shallow-merge into base rows, added rows come first.
 */
export function mergeOverlay(seed, overlay) {
  const doc = { added: overlay?.added ?? [], updated: overlay?.updated ?? {}, removed: overlay?.removed ?? [] }
  const removed = new Set(doc.removed)
  const base = seed.filter(record => !removed.has(record.id)).map(record => (doc.updated[record.id] ? { ...record, ...doc.updated[record.id] } : record))
  const added = doc.added.filter(row => !removed.has(String(row.id)))
  return [...added, ...base]
}

// --- Firestore REST value codec (only what markers and records need) ---
export function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null }
  if (v instanceof Date) return { timestampValue: v.toISOString() }
  if (typeof v === 'string') return { stringValue: v }
  if (typeof v === 'boolean') return { booleanValue: v }
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v }
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } }
  return { mapValue: { fields: toFields(v) } }
}
export const toFields = obj => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => [k, toValue(v)]))
export function fromValue(v) {
  if ('stringValue' in v) return v.stringValue
  if ('integerValue' in v) return Number(v.integerValue)
  if ('doubleValue' in v) return v.doubleValue
  if ('booleanValue' in v) return v.booleanValue
  if ('timestampValue' in v) return v.timestampValue
  if ('arrayValue' in v) return (v.arrayValue.values ?? []).map(fromValue)
  if ('mapValue' in v) return fromFields(v.mapValue.fields ?? {})
  return null
}
export const fromFields = fields => Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, fromValue(v)]))

/** Minimal REST client. `request(method, url, body)` is injectable for tests. */
export function createClient(request = defaultRequest) {
  return {
    async get(path) {
      const res = await request('GET', `${BASE}/${path}`)
      return res ? fromFields(res.fields ?? {}) : null
    },
    // Document ids (and optionally the listed fields) of a collection, all pages.
    async list(path, fieldPaths = []) {
      const out = []
      let token = ''
      do {
        const mask = fieldPaths.map(field => `&mask.fieldPaths=${encodeURIComponent(field)}`).join('')
        const res = await request('GET', `${BASE}/${path}?pageSize=300${mask}${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`)
        for (const item of res?.documents ?? []) out.push({ id: item.name.split('/').pop(), data: fromFields(item.fields ?? {}), ...(item.updateTime ? { updateTime: item.updateTime } : {}) })
        token = res?.nextPageToken ?? ''
      } while (token)
      return out
    },
    async commit(writes) {
      for (const group of chunk(writes)) {
        await request('POST', `${BASE.replace('/documents', '')}/documents:commit`, { writes: group })
      }
    },
  }
}
export const setWrite = (path, data) => ({ update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/${path}`, fields: toFields(data) } })

async function defaultRequest(method, url, body) {
  const res = await fetch(url, { method, headers: { authorization: `Bearer ${accessToken()}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  // Only a read may find nothing: a 404 on a write means a precondition refused the whole batch.
  if (res.status === 404 && method === 'GET') return null
  if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${await res.text()}`)
  return res.json()
}

export const readMarker = (client, id) => client.get(`migrations/${id}`)
export const writeMarker = (client, id, data) => client.commit([setWrite(`migrations/${id}`, { id, appliedAt: new Date().toISOString(), ...data })])

/** True when the migration may run: no marker, or --force. */
export const shouldRun = (marker, force) => !marker || force

/**
 * Standard flow. `plan(client)` returns { report, writes } (writes are REST write objects, see setWrite).
 * Dry-run writes only the report. Apply verifies the backup, honours the marker, commits, then writes the marker.
 */
export async function runMigration(id, argv, plan, deps = {}) {
  const args = parseArgs(argv)
  const client = deps.client ?? createClient()
  const { report, writes } = await plan(client)
  const base = { id, mode: args.apply ? 'apply' : 'dry-run', writeCount: writes.length, ...report }
  if (!args.apply) return { file: writeReport(id, base), applied: false, report: base }
  verifyBackup(args.backup, deps.run)
  const marker = await readMarker(client, id)
  if (!shouldRun(marker, args.force)) return { file: writeReport(id, { ...base, skipped: 'already applied', marker }), applied: false, report: base }
  await client.commit(writes)
  await writeMarker(client, id, { backup: args.backup, writeCount: writes.length })
  return { file: writeReport(id, { ...base, backup: args.backup }), applied: true, report: base }
}
