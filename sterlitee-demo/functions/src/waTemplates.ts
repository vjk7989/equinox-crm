import './options'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { graph, GraphError, GRAPH_BASE, pages } from './graphClient'
import { requireActor } from './hr/auth'
import { mayRunAdSync } from './metaAdsLib'
import { sanitizeWhatsApp } from './waSettings'

const WA_TOKEN = defineSecret('WA_TOKEN')

type Row = Record<string, unknown>
const NOT_CONNECTED = 'WhatsApp account not connected yet'
const NAME_PATTERN = /^[a-z][a-z0-9_]*$/
const PLACEHOLDER_PATTERN = /\{\{\s*(\w+)\s*\}\}/g
const MAX_NAME = 512
const MAX_BODY = 1024
const LANGUAGE_PATTERN = /^[a-z]{2,3}(_[A-Z]{2})?$/
const str = (value: unknown, max = 600) => (typeof value === 'string' ? value.slice(0, max) : '')

// Meta error subcodes/messages mapped to something an exec can act on.
export function readableMetaError(error: GraphError): string {
  const text = `${error.message} ${error.title} ${error.userMsg}`.toLowerCase()
  if (error.code === 190) return 'WhatsApp access expired or not connected — reconnect WhatsApp in Settings'
  if (error.subcode === 2388024 || /already exists|duplicate/.test(text)) return 'A template with this name and language already exists on Meta. Change the name or delete the old one first.'
  if (error.subcode === 2388023 || /being deleted/.test(text)) return 'Meta is still deleting a template with this name and language. Wait about a minute, or use another name.'
  if (/category/.test(text)) return 'Meta rejected the category for this content. Change the category (Marketing or Utility) and submit again.'
  if (error.subcode === 2388293 || error.subcode === 2388043 || /variable|parameter|example/.test(text)) return 'Meta rejected the variables: keep the text longer than the variables, do not start or end with one, and use at most a few.'
  if (error.subcode === 2388040 || /too many characters|too long/.test(text)) return 'The template text is too long for Meta.'
  if (/name|invalid/.test(text) && error.status === 400) return `Meta rejected the template: ${error.message}. Names use lower-case letters, digits and underscores.`
  return `Meta: ${error.message}`
}

const asHttps = (error: unknown): never => {
  if (error instanceof GraphError) throw new HttpsError(error.retryable ? 'unavailable' : 'failed-precondition', readableMetaError(error))
  throw error
}

const slug = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')

const MAX_FOOTER = 60
const MAX_HEADER = 60
const MAX_BUTTON = 25

// Media headers need Meta's resumable upload for a header_handle; until that exists only text headers go out.
function headerComponent(raw: unknown): Row[] {
  const header = (raw ?? null) as Row | null
  if (!header || typeof header !== 'object') return []
  if (header.type !== 'text') {
    const kind = str(header.type, 20) || 'media'
    throw new HttpsError('invalid-argument', `${kind.charAt(0).toUpperCase()}${kind.slice(1)} headers: upload in WhatsApp Manager for now`)
  }
  const text = str(header.text, 200)
  if (!text) return []
  if (text.length > MAX_HEADER) throw new HttpsError('invalid-argument', `Header is over ${MAX_HEADER} characters`)
  if (/[{}]/.test(text)) throw new HttpsError('invalid-argument', 'Header text cannot contain variables')
  return [{ type: 'HEADER', format: 'TEXT', text }]
}

function buttonComponents(raw: unknown): Row[] {
  if (!Array.isArray(raw)) return []
  const items = raw as Row[]
  const out = items.map((item): Row => {
    const text = str(item?.label, 100)
    if (!text || text.length > MAX_BUTTON) throw new HttpsError('invalid-argument', `Button labels must be 1 to ${MAX_BUTTON} characters`)
    if (item.type === 'url') return { type: 'URL', text, url: str(item.value, 2000) }
    if (item.type === 'phone') return { type: 'PHONE_NUMBER', text, phone_number: str(item.value, 30).replace(/[^\d+]/g, '') }
    return { type: 'QUICK_REPLY', text }
  })
  const quick = out.filter(button => button.type === 'QUICK_REPLY').length
  if ((quick && quick !== out.length) || quick > 3 || (!quick && out.length > 2)) throw new HttpsError('invalid-argument', 'Use at most 3 quick replies, or 2 URL or phone buttons, and do not mix them')
  return out
}

// CRM {{placeholder}} tokens become Meta {{1..n}} in order of first appearance; each gets a sample for example.body_text.
export function buildSubmitPayload(template: Row): { name: string; language: string; category: string; components: Row[]; placeholders: string[] } {
  const api = (template.api ?? {}) as Row
  const name = slug(str(api.name) || str(template.name)).slice(0, MAX_NAME)
  if (!NAME_PATTERN.test(name)) throw new HttpsError('invalid-argument', 'Template name must start with a letter and use only lower-case letters, digits and underscores')
  const language = str(api.language, 20) || 'en'
  if (!LANGUAGE_PATTERN.test(language)) throw new HttpsError('invalid-argument', 'Template language must look like en or en_US')
  const category = str(api.category).toUpperCase() === 'MARKETING' ? 'MARKETING' : 'UTILITY'
  const placeholders: string[] = []
  const text = str(template.body, 5000).replace(PLACEHOLDER_PATTERN, (match, key: string) => {
    if (!placeholders.includes(key)) placeholders.push(key)
    return `{{${placeholders.indexOf(key) + 1}}}`
  })
  if (!text.trim()) throw new HttpsError('invalid-argument', 'Template body is empty')
  if (/[{}]/.test(text.replace(/\{\{\d+\}\}/g, ''))) throw new HttpsError('invalid-argument', 'Template text has stray { or } characters. Use {{name}} style variables only.')
  if (text.length > MAX_BODY) throw new HttpsError('invalid-argument', `Template body is over ${MAX_BODY} characters`)
  const body: Row = { type: 'BODY', text }
  const samples = Array.isArray(template.samples) ? template.samples.map(sample => str(sample, 100)) : []
  if (placeholders.length) body.example = { body_text: [placeholders.map((key, index) => samples[index] || `Sample ${key.replace(/_/g, ' ')}`)] }
  const components: Row[] = [...headerComponent(template.header), body]
  const footer = str(template.footer, 200)
  if (footer) {
    if (footer.length > MAX_FOOTER) throw new HttpsError('invalid-argument', `Footer is over ${MAX_FOOTER} characters`)
    components.push({ type: 'FOOTER', text: footer })
  }
  const buttons = buttonComponents(template.buttons)
  if (buttons.length) components.push({ type: 'BUTTONS', buttons })
  return { name, language, category, components, placeholders }
}

function summarize(components: unknown): Row[] {
  if (!Array.isArray(components)) return []
  return components.map(item => {
    const component = (item ?? {}) as Row
    return { type: str(component.type, 30), ...(component.format ? { format: str(component.format, 30) } : {}), ...(component.text ? { text: str(component.text, 1100) } : {}) }
  })
}

async function loadWabaId(db: Firestore): Promise<string> {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { whatsapp?: unknown } | undefined
  const wabaId = sanitizeWhatsApp(doc?.whatsapp).wabaId
  if (!wabaId) throw new HttpsError('failed-precondition', NOT_CONNECTED)
  return wabaId
}

async function findCrmTemplate(db: Firestore, id: string): Promise<Row> {
  const data = (await db.doc('shared_documents/templates').get()).data()
  const list = ((data?.doc as Row | undefined)?.templates ?? data?.templates) as Row[] | undefined
  const found = Array.isArray(list) ? list.find(item => item?.id === id) : undefined
  if (!found) throw new HttpsError('not-found', 'Template not found')
  if (found.channel !== 'whatsapp') throw new HttpsError('invalid-argument', 'Only WhatsApp templates can be submitted to Meta')
  return found
}

export async function runWaTemplates(db: Firestore, data: Row, token: string, base = GRAPH_BASE) {
  const action = str(data.action, 20)
  if (!['sync', 'submit', 'delete'].includes(action)) throw new HttpsError('invalid-argument', 'Unknown action')
  if (!token.trim() || token.trim() === 'not-set') throw new HttpsError('failed-precondition', NOT_CONNECTED)
  const wabaId = await loadWabaId(db)
  try {
    if (action === 'sync') {
      const items = await pages<Row>(`${wabaId}/message_templates`, { token, base, query: { fields: 'id,name,language,category,status,components,rejected_reason', limit: 100 } })
      const syncedAt = new Date().toISOString()
      let synced = 0
      for (const item of items) {
        const name = str(item.name, 512)
        const language = str(item.language, 20)
        if (!name || !LANGUAGE_PATTERN.test(language)) continue
        const reason = str(item.rejected_reason, 200)
        await db.doc(`wa_templates/${name}_${language}`).set({
          name, language, category: str(item.category, 20), status: str(item.status, 30).toUpperCase(), metaId: str(item.id, 40),
          components: summarize(item.components), reason: reason === 'NONE' ? '' : reason, syncedAt,
        }, { merge: true })
        synced++
      }
      return { synced }
    }
    if (action === 'submit') {
      const crm = await findCrmTemplate(db, str(data.templateId, 100))
      const { name, language, category, components } = buildSubmitPayload(crm)
      const result = await graph<Row>(`${wabaId}/message_templates`, { method: 'POST', token, base, body: { name, language, category, components } })
      const status = str(result.status, 30).toUpperCase() || 'PENDING'
      await db.doc(`wa_templates/${name}_${language}`).set({
        name, language, category, status, metaId: str(result.id, 40), components: summarize(components), reason: '', syncedAt: new Date().toISOString(),
      }, { merge: true })
      return { docId: `${name}_${language}`, metaId: str(result.id, 40), status }
    }
    const name = str(data.name, MAX_NAME + 1)
    if (name.length > MAX_NAME || !NAME_PATTERN.test(name)) throw new HttpsError('invalid-argument', 'name is required')
    await graph(`${wabaId}/message_templates`, { method: 'DELETE', token, base, query: { name } })
    // Webhook-created docs may lack a name field, so also match the {name}_{language} id exactly.
    const all = await db.collection('wa_templates').get()
    const stored = { docs: all.docs.filter(doc => doc.data().name === name || (doc.id.startsWith(`${name}_`) && LANGUAGE_PATTERN.test(doc.id.slice(name.length + 1)))) }
    await Promise.all(stored.docs.map(doc => doc.ref.delete()))
    return { deleted: true, removed: stored.docs.length }
  } catch (error) {
    return asHttps(error)
  }
}

// Admin or a marketingRoles role. Request: { action: 'sync' } | { action: 'submit', templateId } | { action: 'delete', name }.
export const waTemplates = onCall({ secrets: [WA_TOKEN], timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const permissions = ((await db.doc('shared_documents/crm_settings').get()).data()?.doc as { permissions?: unknown } | undefined)?.permissions
  if (!mayRunAdSync(actor.role, permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  return runWaTemplates(db, (request.data ?? {}) as Row, WA_TOKEN.value())
})
