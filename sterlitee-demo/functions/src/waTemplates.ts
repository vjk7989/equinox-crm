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
const MAX_BUTTONS = 10

// image and document headers need a header_handle from Meta's resumable upload (uploadHeaderHandle), so the caller passes it in.
function headerComponent(raw: unknown, handle = ''): Row[] {
  const header = (raw ?? null) as Row | null
  if (!header || typeof header !== 'object') return []
  if (header.type === 'location') return [{ type: 'HEADER', format: 'LOCATION' }]
  if (header.type === 'image' || header.type === 'document') {
    if (!handle) throw new HttpsError('invalid-argument', `${header.type === 'image' ? 'Image' : 'Document'} headers need a media file`)
    return [{ type: 'HEADER', format: header.type === 'image' ? 'IMAGE' : 'DOCUMENT', example: { header_handle: [handle] } }]
  }
  if (header.type !== 'text') {
    const kind = str(header.type, 20) || 'media'
    throw new HttpsError('invalid-argument', `${kind.charAt(0).toUpperCase()}${kind.slice(1)} headers are not supported`)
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
  const count = (type: string) => out.filter(button => button.type === type).length
  if (count('QUICK_REPLY') > 3 || count('URL') > 2 || count('PHONE_NUMBER') > 1 || out.length > MAX_BUTTONS) throw new HttpsError('invalid-argument', 'Use at most 3 quick replies, 2 URL buttons and 1 phone button')
  const quickAt = out.flatMap((button, index) => (button.type === 'QUICK_REPLY' ? [index] : []))
  if (quickAt.length && quickAt[quickAt.length - 1] - quickAt[0] !== quickAt.length - 1) throw new HttpsError('invalid-argument', 'Put the quick replies next to each other, before or after the other buttons')
  return out
}

// CRM {{placeholder}} tokens become Meta {{1..n}} in order of first appearance; each gets a sample for example.body_text.
export function buildSubmitPayload(template: Row, headerHandle = ''): { name: string; language: string; category: string; components: Row[]; placeholders: string[] } {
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
  if (/^\s*\{\{\d+\}\}/.test(text) || /\{\{\d+\}\}\s*$/.test(text)) throw new HttpsError('invalid-argument', 'A template body cannot start or end with a variable. Add some text before the first and after the last variable')
  if (/[{}]/.test(text.replace(/\{\{\d+\}\}/g, ''))) throw new HttpsError('invalid-argument', 'Template text has stray { or } characters. Use {{name}} style variables only.')
  if (text.length > MAX_BODY) throw new HttpsError('invalid-argument', `Template body is over ${MAX_BODY} characters`)
  const body: Row = { type: 'BODY', text }
  const samples = Array.isArray(template.samples) ? template.samples.map(sample => str(sample, 100)) : []
  if (placeholders.length) body.example = { body_text: [placeholders.map((key, index) => samples[index] || `Sample ${key.replace(/_/g, ' ')}`)] }
  const components: Row[] = [...headerComponent(template.header, headerHandle), body]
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

async function loadAppId(db: Firestore): Promise<string> {
  const doc = (await db.doc('shared_documents/crm_settings').get()).data()?.doc as { whatsapp?: unknown } | undefined
  const appId = sanitizeWhatsApp(doc?.whatsapp).appId
  if (!appId) throw new HttpsError('failed-precondition', 'Enter the Meta App ID in the WhatsApp settings first. Media headers need it to upload the sample file.')
  return appId
}

// Loose on purpose: the app's root tsc (DOM lib) and the functions tsc (Node lib) type fetch differently.
export type FetchLike = (url: string, init?: Record<string, unknown>) => Promise<{ ok: boolean; status: number; headers: { get(name: string): string | null }; arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> }>
const defaultFetch: FetchLike = (url, init) => fetch(url, init as RequestInit)

const HEADER_MEDIA = {
  image: { maxBytes: 5 * 1024 * 1024, types: ['image/jpeg', 'image/png'], label: 'image' },
  document: { maxBytes: 100 * 1024 * 1024, types: ['application/pdf'], label: 'document' },
} as const
const TYPE_BY_EXTENSION: Record<string, string> = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg' }

// Fetches the header file and gives it to Meta's resumable upload, returning the handle for example.header_handle.
// The file URL must be public https (a stored download link); the token only ever goes to Meta.
export async function uploadHeaderHandle(kind: 'image' | 'document', mediaUrl: string, appId: string, token: string, base: string, fetchImpl: FetchLike = defaultFetch): Promise<string> {
  const rule = HEADER_MEDIA[kind]
  let url: URL
  try {
    url = new URL(mediaUrl)
  } catch {
    throw new HttpsError('invalid-argument', `The ${rule.label} header link is not a valid address`)
  }
  const host = url.hostname.replace(/\.$/, '')
  if (url.protocol !== 'https:' || host === 'localhost' || host.endsWith('.localhost') || /^[\d.]+$/.test(url.hostname) || url.hostname.includes(':')) throw new HttpsError('invalid-argument', `The ${rule.label} header link must be a public https address`)
  const tooBig = () => new HttpsError('invalid-argument', `The ${rule.label} header file is over ${rule.maxBytes / (1024 * 1024)} MB`)
  let bytes: Uint8Array
  let type: string
  try {
    const response = await fetchImpl(url.href, { redirect: 'error', signal: AbortSignal.timeout(60_000) })
    if (!response.ok) throw new HttpsError('failed-precondition', `Could not download the ${rule.label} header file (HTTP ${response.status})`)
    if (Number(response.headers.get('content-length') ?? 0) > rule.maxBytes) throw tooBig()
    bytes = new Uint8Array(await response.arrayBuffer())
    type = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    // The extension only fills in a missing or generic type; a declared type (even a wrong one) is refused below.
    if (!type || type === 'application/octet-stream' || type === 'binary/octet-stream') type = TYPE_BY_EXTENSION[url.pathname.split('.').pop()?.toLowerCase() ?? ''] ?? type
  } catch (error) {
    if (error instanceof HttpsError) throw error
    throw new HttpsError('failed-precondition', `Could not download the ${rule.label} header file`)
  }
  if (bytes.length > rule.maxBytes) throw tooBig()
  if (!bytes.length) throw new HttpsError('invalid-argument', `The ${rule.label} header file is empty`)
  if (!(rule.types as readonly string[]).includes(type)) throw new HttpsError('invalid-argument', `The ${rule.label} header must be ${rule.types.join(' or ')}`)
  const segment = url.pathname.split('/').pop() ?? ''
  let fileName = segment
  try {
    fileName = decodeURIComponent(segment)
  } catch {
    // keep the raw segment
  }
  fileName = fileName || rule.label
  const session = await graph<Row>(`${appId}/uploads`, { method: 'POST', token, base, query: { file_name: fileName.slice(0, 100), file_length: bytes.length, file_type: type } })
  const uploadId = str(session.id, 200)
  if (!uploadId) throw new HttpsError('failed-precondition', 'Meta did not start the file upload')
  let handle = ''
  try {
    const response = await fetchImpl(`${base}/${uploadId}`, { method: 'POST', headers: { Authorization: `OAuth ${token}`, file_offset: '0' }, body: bytes, signal: AbortSignal.timeout(120_000) })
    const json = (await response.json().catch(() => ({}))) as Row
    if (!response.ok) throw new HttpsError('failed-precondition', 'Meta refused the header file upload')
    handle = str(json.h, 1000)
  } catch (error) {
    if (error instanceof HttpsError) throw error
    throw new HttpsError('unavailable', 'The header file upload to Meta failed')
  }
  if (!handle) throw new HttpsError('failed-precondition', 'Meta did not return a handle for the header file')
  return handle
}

export async function runWaTemplates(db: Firestore, data: Row, token: string, base = GRAPH_BASE, deps: { fetch?: FetchLike } = {}) {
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
      const header = (crm.header ?? {}) as Row
      const mediaKind = header.type === 'image' || header.type === 'document' ? header.type : null
      const mediaUrl = mediaKind ? str(header.mediaUrl, 2000).trim() : ''
      if (mediaKind && !mediaUrl) throw new HttpsError('invalid-argument', `${mediaKind === 'image' ? 'Image' : 'Document'} headers need a media file`)
      // Validate the template first so a bad one does not use up an upload.
      buildSubmitPayload(crm, mediaKind ? 'pending' : '')
      const handle = mediaKind ? await uploadHeaderHandle(mediaKind, mediaUrl, await loadAppId(db), token, base, deps.fetch) : ''
      const { name, language, category, components } = buildSubmitPayload(crm, handle)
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
