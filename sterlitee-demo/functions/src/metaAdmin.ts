import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { graph, GraphError, GRAPH_BASE, pages } from './graphClient'
import { requireActor } from './hr/auth'
import { backfillForm } from './metaBackfill'
import { istDay, mayRunAdSync } from './metaAdsLib'
import { scrubToken } from './metaLib'
import { pageToken, withPageToken } from './metaToken'
import { loadMetaSettings, processLeadgen, type FetchLike } from './metaProcess'
import { loadMetaManage } from './metaManageSettings'
import { applyChanges, buildFormPayload, copyName, FORM_READ_FIELDS, formInputFromGraph, parseFormInput, type FormInput } from './metaFormsLib'
import { auditEntry, writeAudit } from './metaChangeLib'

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

type Actor = { email: string; role: string }

// Meta writes are never retried: graph() makes one attempt. The audit row is written for success and failure alike.
async function auditForm(db: Firestore, actor: Actor, entry: { action: string; objectId?: string; objectName?: string; before?: unknown; after?: unknown; error?: unknown }) {
  const failed = entry.error !== undefined
  const message = entry.error instanceof Error ? entry.error.message : String(entry.error ?? '')
  try {
    await writeAudit(db, auditEntry({ by: actor.email, role: actor.role, source: 'user', level: 'form', result: failed ? 'error' : 'ok', ...entry, error: failed ? message : undefined }))
  } catch (error) {
    console.error('metaAdmin: could not write meta_audit', error)
  }
}

// The opt-in answer only reaches the lead if the CRM knows which field it is.
async function mapOptInField(db: Firestore, key: string) {
  const { meta } = await loadMetaSettings(db)
  if (meta.fieldMap[key]) return false
  await db.doc('shared_documents/crm_settings').set({ doc: { meta: { fieldMap: { [key]: 'waOptIn' } } } }, { merge: true })
  return true
}

async function createForm(db: Firestore, pageId: string, token: string, base: string, actor: Actor, input: FormInput, action: string, before?: unknown) {
  const defaults = (await loadMetaManage(db)).forms
  const payload = buildFormPayload(input, defaults)
  const name = String(payload.name)
  let formId = ''
  try {
    const created = await withPageToken(token, pageId, base, pageTok => graph<{ id?: unknown }>(`${pageId}/leadgen_forms`, { method: 'POST', token: pageTok, base, body: payload }))
    formId = String(created.id ?? '')
  } catch (error) {
    await auditForm(db, actor, { action, objectName: name, before, after: payload, error })
    throw error
  }
  await auditForm(db, actor, { action, objectId: formId, objectName: name, before, after: payload })
  const optIn = { ...defaults.waOptIn, ...input.waOptIn }
  let fieldMapAdded = false
  if (optIn.enabled) {
    try {
      fieldMapAdded = await mapOptInField(db, optIn.key)
    } catch (error) {
      console.warn('metaAdmin: could not map the opt-in field', error)
    }
  }
  return { formId, fieldMapAdded }
}

async function archiveForm(db: Firestore, pageId: string, token: string, base: string, actor: Actor, formId: string, objectName?: string) {
  try {
    await withPageToken(token, pageId, base, pageTok => graph(formId, { method: 'POST', token: pageTok, base, body: { status: 'ARCHIVED' } }))
  } catch (error) {
    await auditForm(db, actor, { action: 'archiveForm', objectId: formId, objectName, before: { status: 'ACTIVE' }, after: { status: 'ARCHIVED' }, error })
    throw error
  }
  await auditForm(db, actor, { action: 'archiveForm', objectId: formId, objectName, before: { status: 'ACTIVE' }, after: { status: 'ARCHIVED' } })
}

export async function runMetaAdmin(db: Firestore, data: Row, token: string, base = GRAPH_BASE, actor: Actor = { email: 'system', role: '' }) {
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
    if (action === 'createForm') {
      const pageId = await pageIdOf(db)
      const { formId, fieldMapAdded } = await createForm(db, pageId, token, base, actor, parseFormInput(data), 'createForm')
      return { formId, fieldMapAdded }
    }
    if (action === 'archiveForm') {
      const formId = text(data.formId)
      if (!ID.test(formId)) throw new HttpsError('invalid-argument', 'formId is required')
      await archiveForm(db, await pageIdOf(db), token, base, actor, formId)
      return { archived: true }
    }
    if (action === 'duplicateForm') {
      const formId = text(data.formId)
      if (!ID.test(formId)) throw new HttpsError('invalid-argument', 'formId is required')
      const pageId = await pageIdOf(db)
      const original = await withPageToken(token, pageId, base, pageTok => graph<Row>(formId, { token: pageTok, base, query: { fields: FORM_READ_FIELDS } }))
      const changes = parseFormInput({ ...(typeof data.changes === 'object' && data.changes !== null ? data.changes : {}), name: data.name })
      const rebuilt = applyChanges(formInputFromGraph(original), changes)
      rebuilt.name = changes.name || copyName(String(original.name ?? 'Form'))
      const { formId: newFormId, fieldMapAdded } = await createForm(db, pageId, token, base, actor, rebuilt, 'duplicateForm', { formId, name: original.name })
      // The original goes only after the copy exists; a failure here leaves both live and says so.
      let archived = false
      let archiveError = ''
      if (data.archiveOriginal === true) {
        try {
          await archiveForm(db, pageId, token, base, actor, formId, typeof original.name === 'string' ? original.name : undefined)
          archived = true
        } catch (error) {
          archiveError = error instanceof Error ? error.message : String(error)
        }
      }
      return { formId: newFormId, fieldMapAdded, archived, ...(archiveError ? { archiveError } : {}) }
    }
    if (action === 'testLead') {
      const formId = text(data.formId)
      if (!ID.test(formId)) throw new HttpsError('invalid-argument', 'formId is required')
      const pageId = await pageIdOf(db)
      const audit = (result: 'ok' | 'error', objectId: string, error?: string) =>
        writeAudit(db, auditEntry({ by: actor?.email ?? 'unknown', role: actor?.role ?? '', source: 'user', action: 'testLead', level: 'form', objectId: formId, ...(objectId ? { after: objectId } : {}), result, error }))
      const fieldData = [{ name: 'full_name', values: ['CRM Test Lead'] }, { name: 'phone_number', values: ['+919999999999'] }]
      const create = () => withPageToken(token, pageId, base, pageTok => graph<Row>(`${formId}/test_leads`, { method: 'POST', token: pageTok, base, body: { field_data: fieldData } }))
      let leadId: string
      try {
        let created: Row
        try {
          created = await create()
        } catch (error) {
          // Meta allows one test lead per form: remove the old one, then create once more (the only retry).
          // Only Meta's own message counts: "does not exist" or a user-facing note must not start a delete.
          if (!(error instanceof GraphError) || !/already exists?/i.test(error.message)) throw error
          const old = await withPageToken(token, pageId, base, pageTok => pages<Row>(`${formId}/test_leads`, { token: pageTok, base, query: { fields: 'id', limit: 25 } }))
          for (const lead of old) {
            const id = text(lead.id, 40)
            if (ID.test(id)) await withPageToken(token, pageId, base, pageTok => graph(id, { method: 'DELETE', token: pageTok, base }))
          }
          created = await create()
        }
        leadId = text(created.id, 40)
        if (!leadId) throw new HttpsError('unavailable', 'Meta did not return the test lead id')
      } catch (error) {
        await audit('error', '', error instanceof GraphError || error instanceof HttpsError ? error.message : 'failed').catch(() => undefined)
        throw error
      }
      // The lead exists on Meta by now: a failing audit write must not turn that into a failure.
      await audit('ok', leadId).catch(failure => console.error('metaAdmin: audit write failed', scrubToken(failure instanceof Error ? failure.message : String(failure), token)))
      return { leadId }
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

// Admin or a marketingRoles role. Request: { action: 'listForms' | 'retry' | 'backfill' | 'subscribePage' | 'createForm' | 'archiveForm' | 'duplicateForm', leadgenId?, formId?, since?, dryRun?, cursor?, form fields? }.
export const metaAdmin = onCall({ secrets: [META_PAGE_TOKEN], timeoutSeconds: 300 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const permissions = ((await db.doc('shared_documents/crm_settings').get()).data()?.doc as { permissions?: unknown } | undefined)?.permissions
  if (!mayRunAdSync(actor.role, permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  return runMetaAdmin(db, (request.data ?? {}) as Row, META_PAGE_TOKEN.value(), undefined, { email: actor.email, role: actor.role })
})
