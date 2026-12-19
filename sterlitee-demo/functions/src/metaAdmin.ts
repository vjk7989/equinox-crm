import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { graph, GraphError, GRAPH_BASE, pages } from './graphClient'
import { requireActor } from './hr/auth'
import { backfillForm } from './metaBackfill'
import { istDay, mayRunAdSync } from './metaAdsLib'
import { pageToken, withPageToken } from './metaToken'
import { loadMetaSettings, processLeadgen, type FetchLike } from './metaProcess'

const META_PAGE_TOKEN = defineSecret('META_PAGE_TOKEN')
const text = (value: unknown, max = 100) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const ID = /^\d{1,30}$/

type Row = Record<string, unknown>

async function pageIdOf(db: Firestore): Promise<string> {
  const id = text((await db.doc('integrations/meta').get()).data()?.pageId)
  if (!ID.test(id)) throw new HttpsError('failed-precondition', 'Meta page id is not set in integrations/meta')
  return id
}

// Graph messages are already token-scrubbed by the client; only the message reaches the caller.
const asHttps = (error: unknown): never => {
  if (error instanceof GraphError) throw new HttpsError('unavailable', `Meta: ${error.message}`)
  throw error
}

export async function runMetaAdmin(db: Firestore, data: Row, token: string, base = GRAPH_BASE) {
  const action = text(data.action, 30)
  try {
    if (action === 'listForms') {
      const pageId = await pageIdOf(db)
      const forms = await withPageToken(token, pageId, base, pageTok => pages<Row>(`${pageId}/leadgen_forms`, { token: pageTok, base, query: { fields: 'id,name,status,questions', limit: 100 } }))
      return {
        forms: forms.map(form => ({
          id: String(form.id ?? ''), name: String(form.name ?? ''), status: String(form.status ?? ''),
          questions: (Array.isArray(form.questions) ? (form.questions as Row[]) : []).map(q => ({ key: String(q.key ?? ''), label: String(q.label ?? ''), type: String(q.type ?? '') })),
        })),
      }
    }
    if (action === 'retry') {
      const leadgenId = text(data.leadgenId)
      if (!ID.test(leadgenId)) throw new HttpsError('invalid-argument', 'leadgenId is required')
      const stored = await db.doc(`meta_leads/${leadgenId}`).get()
      if (stored.data()?.status !== 'fetch_failed') throw new HttpsError('failed-precondition', 'Only a lead whose fetch failed can be retried')
      const change = { leadgenId, formId: text(stored.data()?.formId), pageId: text(stored.data()?.pageId), adId: text(stored.data()?.adId) }
      const pageId = change.pageId || text((await db.doc('integrations/meta').get()).data()?.pageId)
      const rebased: FetchLike = (url, init) => fetch(url.replace(GRAPH_BASE, base), init)
      return { outcome: await processLeadgen(db, await loadMetaSettings(db), { ...change, pageId: ID.test(pageId) ? pageId : '' }, token, base === GRAPH_BASE ? undefined : rebased) }
    }
    if (action === 'backfill') {
      const formId = text(data.formId)
      const since = text(data.since)
      if (!ID.test(formId)) throw new HttpsError('invalid-argument', 'formId is required')
      const sinceMs = /^\d{4}-\d{2}-\d{2}$/.test(since) ? Date.parse(`${since}T00:00:00+05:30`) : NaN
      // Date.parse rolls 2026-02-30 over to March; the round trip catches that.
      if (Number.isNaN(sinceMs) || istDay(new Date(sinceMs)) !== since) throw new HttpsError('invalid-argument', 'since must be YYYY-MM-DD')
      const pageId = await pageIdOf(db)
      const result = await backfillForm(db, await loadMetaSettings(db), {
        formId, sinceSeconds: Math.floor(sinceMs / 1000), token, dryRun: data.dryRun !== false, cursor: text(data.cursor, 500) || undefined, pageId, base,
      })
      return result
    }
    if (action === 'subscribePage') {
      const pageId = await pageIdOf(db)
      await withPageToken(token, pageId, base, pageTok => graph(`${pageId}/subscribed_apps`, { method: 'POST', token: pageTok, base, query: { subscribed_fields: 'leadgen' } }))
      return { subscribed: true }
    }
  } catch (error) {
    return asHttps(error)
  }
  throw new HttpsError('invalid-argument', 'Unknown action')
}

// Admin or a marketingRoles role. Request: { action: 'listForms' | 'retry' | 'backfill' | 'subscribePage', leadgenId?, formId?, since?, dryRun?, cursor? }.
export const metaAdmin = onCall({ secrets: [META_PAGE_TOKEN], timeoutSeconds: 300 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const permissions = ((await db.doc('shared_documents/crm_settings').get()).data()?.doc as { permissions?: unknown } | undefined)?.permissions
  if (!mayRunAdSync(actor.role, permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  return runMetaAdmin(db, (request.data ?? {}) as Row, META_PAGE_TOKEN.value())
})
