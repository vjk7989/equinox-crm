// M10: Invited -> Active for every access user who has signed in (activity_log login event, or an Auth lastLoginAt).
// Dry-run by default; --apply --backup=gs://... writes (see lib.mjs). Deactivated and never-signed-in users are untouched; a re-run finds 0.
// Same flip as functions/src/accessSync.ts activateInvited, for many emails at once. Reports use list positions, not names or emails.
import { pathToFileURL } from 'node:url'
import { accessToken, createClient, PROJECT_ID, runMigration, toFields } from './lib.mjs'

export const ID = 'm10-access-activate'
export const BY = 'system:m10'
const norm = value => (typeof value === 'string' ? value.trim().toLowerCase() : '')

/** Pure. `signedIn` is a Set of lowercase emails. Returns { doc, flipped } (doc is null when nothing changes). */
export function flipInvited(access, signedIn) {
  if (!access || typeof access !== 'object') return { doc: null, flipped: [] }
  const flipped = []
  const users = Array.isArray(access.users)
    ? access.users.map((user, idx) => {
        if (user && user.status === 'Invited' && signedIn.has(norm(user.email))) { flipped.push({ in: 'users', idx }); return { ...user, status: 'Active' } }
        return user
      })
    : access.users
  let overrides = access.overrides
  if (overrides && typeof overrides === 'object') {
    const next = { ...overrides }
    for (const key of Object.keys(next)) {
      if (next[key]?.status === 'Invited' && signedIn.has(norm(key))) { flipped.push({ in: 'overrides', idx: flipped.length }); next[key] = { ...next[key], status: 'Active' } }
    }
    overrides = next
  }
  return { doc: flipped.length ? { ...access, users, overrides } : null, flipped }
}

export function buildPlan({ access, logs, authEmails }, now = new Date()) {
  const signedIn = new Set()
  for (const item of logs) if (item.data.event === 'login' && norm(item.data.email)) signedIn.add(norm(item.data.email))
  for (const email of authEmails) if (norm(email)) signedIn.add(norm(email))
  const { doc, flipped } = flipInvited(access?.doc, signedIn)
  const report = { usersInList: Array.isArray(access?.doc?.users) ? access.doc.users.length : 0, signedInEmails: signedIn.size, flipped }
  const writes = doc ? [{
    update: { name: `projects/${PROJECT_ID}/databases/(default)/documents/shared_documents/access`, fields: toFields({ doc, updatedAt: now.toISOString(), updatedBy: BY }) },
    updateMask: { fieldPaths: ['doc', 'updatedAt', 'updatedBy'] },
  }] : []
  return { report, writes }
}

/** Emails of Auth accounts that have signed in at least once (lastLoginAt > 0). */
export async function authSignedIn(fetchPage = defaultPage) {
  const out = []
  let token = ''
  do {
    const res = await fetchPage(token)
    for (const user of res.users ?? []) if (user.email && Number(user.lastLoginAt) > 0) out.push(String(user.email).toLowerCase())
    token = res.nextPageToken ?? ''
  } while (token)
  return out
}
async function defaultPage(token) {
  const url = `https://identitytoolkit.googleapis.com/v1/projects/${PROJECT_ID}/accounts:batchGet?maxResults=500${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`
  const res = await fetch(url, { headers: { authorization: `Bearer ${accessToken()}`, 'x-goog-user-project': PROJECT_ID } })
  if (!res.ok) throw new Error(`accounts:batchGet -> ${res.status}`)
  return res.json()
}

async function main(argv) {
  const result = await runMigration(ID, argv, async client => {
    const [access, logs, authEmails] = await Promise.all([client.get('shared_documents/access'), client.list('activity_log', ['event', 'email']), authSignedIn()])
    return buildPlan({ access, logs, authEmails })
  }, { client: createClient() })
  const { report } = result
  console.log(`mode: ${report.mode}  writes: ${report.writeCount}  applied: ${result.applied}`)
  console.log(`users: ${report.usersInList}, signed-in emails: ${report.signedInEmails}, to flip: ${JSON.stringify(report.flipped)}`)
  console.log(`report: ${result.file}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv.slice(2))
