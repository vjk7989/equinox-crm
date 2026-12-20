import './options'
import { randomUUID } from 'node:crypto'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { sanitizeBookings, type BookingSettings, type RoleKey } from './crm/bookingSettingsLib'
import { buildValues, fillDocument, formatDateIst, type DocumentContext, type DocumentKind } from './crm/documentLib'
import { entityOfProject, sanitizeEntities, sanitizeProjectMeta, seriesKey, type Entity, type ProjectMeta } from './crm/entityLib'
import { kycWarning } from './crm/kycLib'
import { labelOf, sanitizeLists, type Lists } from './crm/listsLib'
import { paragraphsOf } from './hr/lettersLib'
import { requireActor, type Actor } from './hr/auth'
import { renderLetter } from './hr/pdf'
import { normaliseEmail } from './lib'
import { nextNumber } from './numbering'
import { sanitizeWhatsApp, type WhatsAppSettings } from './waSettings'

export const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().slice(0, max) : '')

// Not a Firestore id ('.', '..', '__x__') or a storage path part.
export function requireId(value: unknown, label: string): string {
  const id = text(value, 201)
  if (!id || id.length > 200 || id.includes('/') || id === '.' || id === '..' || /^__.*__$/.test(id)) throw new HttpsError('invalid-argument', `${label} is required`)
  return id
}

export type Phase4Settings = { entities: Entity[]; projectMeta: Record<string, ProjectMeta>; bookings: BookingSettings; lists: Lists; quietHours: WhatsAppSettings['quietHours'] }

// Every admin-set value (roles, templates, lists, entities) is read here, so no caller carries its own defaults.
export async function loadPhase4Settings(db: Firestore): Promise<Phase4Settings> {
  const doc = ((await db.doc('shared_documents/crm_settings').get()).data() as { doc?: Record<string, unknown> } | undefined)?.doc ?? {}
  const entities = sanitizeEntities(doc.entities)
  return { entities, projectMeta: sanitizeProjectMeta(doc.projectMeta, entities), bookings: sanitizeBookings(doc.bookings), lists: sanitizeLists(doc.lists), quietHours: sanitizeWhatsApp(doc.whatsapp).quietHours }
}

export const mayDo = (actor: Actor, settings: Phase4Settings, key: RoleKey): boolean => actor.isAdmin || settings.bookings.roles[key].includes(actor.role)

// Executives list their own rows by execEmail, which rules cannot derive per row in a query, so every row carries it.
export const execEmailOf = (booking: Record<string, unknown>, customer?: Record<string, unknown>): string => normaliseEmail(booking.execEmail) || normaliseEmail(customer?.execEmail)

const KIND_BY_SERIES: Record<string, DocumentKind> = { bkg: 'booking-confirmation', alt: 'allotment', dmd: 'demand', rct: 'receipt', pos: 'possession', dcq: 'design-change-quote' }
const KINDS = new Set<string>(Object.values(KIND_BY_SERIES))

// Admin templates reuse a built-in series; anything else gets the common placeholders only.
const kindOf = (templateId: string, series: string): DocumentKind => (KINDS.has(templateId) ? (templateId as DocumentKind) : KIND_BY_SERIES[series.toLowerCase()] ?? 'allotment')

const QUOTE_VALID_DAYS = 15

// Fills a template body. Built-in bodies use booking.agreedValue / booking.bookedOn (documentLib: booking.value / booking.date) and
// the quote says "valid until {{dueOn}}", which documentLib only knows for demands, so those are supplied here.
export function renderBody(kind: DocumentKind, body: string, context: DocumentContext): string {
  const values = buildValues(kind, context)
  const booking = buildValues('booking-confirmation', context)
  values['booking.agreedValue'] = booking['booking.value']
  values['booking.bookedOn'] = booking['booking.date']
  if (!('dueOn' in values)) values.dueOn = formatDateIst(new Date((context.now ?? new Date()).getTime() + QUOTE_VALID_DAYS * 86_400_000))
  // documentLib leaves a placeholder with no value as {{...}}; a letter must never carry one.
  return fillDocument(body, values).replace(/\{\{[^{}]*\}\}/g, '—')
}

export type IssueInput = {
  bookingId: string
  templateId: string
  issuedBy: string
  demand?: DocumentContext['demand']
  receipt?: DocumentContext['receipt']
  designChange?: DocumentContext['designChange']
  booking?: DocumentContext['booking'] // overrides, for facts not stored yet (possession date)
  now?: Date
}
export type IssuedDocument = { id: string; number: string; version: number; path: string; url: string; portalVisible: boolean; kycWarning: boolean }

// Numbers the document (the number is kept across versions), renders it with renderLetter and stores the PDF with a download token.
// No role check: callers (callables, handover, demands) have done theirs. KYC gaps only set kycWarning, they never refuse.
export async function issueDocumentInternal(db: Firestore, input: IssueInput): Promise<IssuedDocument> {
  const now = input.now ?? new Date()
  const bookingSnap = await db.doc(`crm_bookings/${input.bookingId}`).get()
  if (!bookingSnap.exists) throw new HttpsError('not-found', 'Unknown booking')
  const booking = bookingSnap.data() ?? {}
  if (booking.archived === true) throw new HttpsError('failed-precondition', 'This booking is archived')
  const settings = await loadPhase4Settings(db)
  const template = settings.bookings.templates.find(item => item.id === input.templateId && !item.hidden)
  if (!template) throw new HttpsError('not-found', 'Unknown document template')
  const kind = kindOf(template.id, template.series)
  if (kind === 'demand' && !input.demand) throw new HttpsError('failed-precondition', 'A demand letter needs its demand')
  if (kind === 'receipt' && !input.receipt) throw new HttpsError('failed-precondition', 'A receipt needs its receipt record')
  const customerId = text(booking.customerId, 200)
  const [customerSnap, unitSnap] = await Promise.all([customerId ? db.doc(`crm_customers/${customerId}`).get() : null, booking.unitId ? db.doc(`crm_units/${text(booking.unitId, 200)}`).get() : null])
  const customer = customerSnap?.data()
  const unit = unitSnap?.data() ?? {}
  const projectId = text(booking.projectId, 200) || text(unit.project, 200)
  const entity = entityOfProject({ entities: settings.entities, projectMeta: settings.projectMeta }, projectId)
  const kyc = kycWarning(customer, { kycDocs: settings.lists.kycDocs })

  const series = seriesKey(template.series)
  const bookingId = input.bookingId
  const issued = await db.runTransaction(async tx => {
    const previous = await tx.get(db.collection('crm_documents').where('bookingId', '==', bookingId).where('templateId', '==', template.id))
    let version = 0
    let number = ''
    for (const item of previous.docs) {
      const v = Number(item.data().version) || 0
      if (v > version) { version = v; number = String(item.data().number ?? '') }
    }
    // A re-issue is the same letter again: it keeps its number and only the version grows.
    if (!number) number = await nextNumber(tx, entity, series, now, projectId)
    version += 1
    const id = `${bookingId}_${template.id}_v${version}`
    const path = `crm-documents/${bookingId}/${template.id}_v${version}.pdf`
    const token = randomUUID()
    tx.create(db.doc(`crm_documents/${id}`), {
      kind, templateId: template.id, bookingId, customerId, number, version, pdfPath: path, pdfToken: token,
      issuedAt: now.getTime(), issuedBy: input.issuedBy, portalVisible: template.portalVisible,
      kycWarning: kyc.missing.length > 0, kycMissing: kyc.missing.map(item => `${item.name}: ${item.label}`),
      entityId: entity.id, projectId, execEmail: execEmailOf(booking, customer), archived: false, archivedAt: null, archivedBy: null,
    })
    return { id, version, number, path, token }
  })

  const ref = db.doc(`crm_documents/${issued.id}`)
  try {
    const context: DocumentContext = {
      entity: { name: entity.name, address: entity.address },
      project: { name: labelOf(settings.lists.projects, projectId) },
      customer: { applicants: Array.isArray(customer?.applicants) ? customer.applicants : [] },
      unit: { no: text(unit.unitNo, 40) },
      booking: { number: text(booking.number, 80), bookedOn: text(booking.bookedOn, 10), agreedValuePaise: Number(booking.agreedValuePaise), possessionOn: booking.handover?.possessionOn, dlpEndsOn: booking.handover?.dlpEndsOn, ...input.booking },
      demand: input.demand, receipt: input.receipt, designChange: input.designChange, now,
    }
    const body = renderBody(kind, template.body, context)
    const meta = `No. ${issued.number}${issued.version > 1 ? ` (version ${issued.version})` : ''}`
    const pdf = await renderLetter(template.title, [meta, ...paragraphsOf(body)], { name: entity.name, address: entity.address })
    const bucket = getStorage().bucket()
    await bucket.file(issued.path).save(Buffer.from(pdf), { contentType: 'application/pdf', metadata: { metadata: { firebaseStorageDownloadTokens: issued.token } } })
    return {
      id: issued.id, number: issued.number, version: issued.version, path: issued.path, portalVisible: template.portalVisible, kycWarning: kyc.missing.length > 0,
      url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(issued.path)}?alt=media&token=${issued.token}`,
    }
  } catch (error) {
    // A row without a PDF would be a dead entry in the list; only this fresh version is removed, never an earlier one.
    await ref.delete().catch(() => undefined)
    console.error('issueDocumentInternal failed', input.bookingId, error)
    throw new HttpsError('internal', 'Could not save the PDF. Try again.')
  }
}

const refOf = async (db: Firestore, collection: string, id: unknown, bookingId: string, label: string) => {
  if (id === undefined || id === null || id === '') return undefined
  const snap = await db.doc(`${collection}/${requireId(id, label)}`).get()
  const data = snap.data()
  if (!data || data.bookingId !== bookingId) throw new HttpsError('not-found', `Unknown ${label.toLowerCase()}`)
  return data
}

export const issueCrmDocument = onCall({ timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadPhase4Settings(db)
  if (!mayDo(actor, settings, 'issueDocument')) throw new HttpsError('permission-denied', 'Not permitted')
  const data = (request.data ?? {}) as Record<string, unknown>
  const bookingId = requireId(data.bookingId, 'Booking')
  const templateId = requireId(data.templateId, 'Template')
  const [demand, receipt, designChange] = await Promise.all([
    refOf(db, 'crm_demands', data.demandId, bookingId, 'Demand'),
    refOf(db, 'crm_receipts', data.receiptId, bookingId, 'Receipt'),
    refOf(db, 'crm_design_changes', data.designChangeId, bookingId, 'Design change'),
  ])
  return issueDocumentInternal(db, {
    bookingId, templateId, issuedBy: actor.email,
    demand: demand && { number: demand.number, amountPaise: demand.amountPaise, dueOn: demand.dueOn },
    receipt: receipt && { number: receipt.number, amountPaise: receipt.amountPaise, mode: receipt.mode, reference: receipt.reference, receivedOn: receipt.receivedOn },
    designChange: designChange && { request: designChange.request, quotePaise: designChange.quotePaise },
  })
})
