import './options'
import { randomUUID } from 'node:crypto'
import { getFirestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { mayIssueCostSheet } from './crm/costSheetAccessLib'
import { renderCostSheetPdf } from './crm/costSheetPdfLib'
import { priceVilla } from './crm/pricingLib'
import { sanitizeRates } from './crm/ratesLib'
import { unitPricingInput, unitPricingSourceOf } from './crm/unitPricingInput'
import { sanitizeVillaTypes, villaTypeDefaults } from './crm/villaTypesLib'
import { requireActor } from './hr/auth'

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

// Prices the villa on the server (same mapping as the cost sheet and the booking), stores an immutable cost_sheets/{unitId}_v{n}
// with the price snapshot, and saves the PDF to cost-sheets/{unitId}/v{n}.pdf. Re-issuing adds a version; old ones are never changed.
export const issueCostSheet = onCall({ timeoutSeconds: 120 }, async request => {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settingsSnapshot = await db.doc('shared_documents/crm_settings').get()
  const settings = (settingsSnapshot.data() as { doc?: { permissions?: unknown; villaTypes?: unknown } } | undefined)?.doc
  if (!mayIssueCostSheet(actor.role, settings?.permissions)) throw new HttpsError('permission-denied', 'Not permitted')
  const unitId = text((request.data as { unitId?: unknown } | undefined)?.unitId, 201)
  // Not a Firestore id ('.', '..', '__x__') or a storage path part.
  if (!unitId || unitId.length > 200 || unitId.includes('/') || unitId === '.' || unitId === '..' || /^__.*__$/.test(unitId)) throw new HttpsError('invalid-argument', 'Villa is required')

  const [unitSnapshot, ratesSnapshot] = await Promise.all([db.doc(`crm_units/${unitId}`).get(), db.doc('shared_documents/rates').get()])
  if (!unitSnapshot.exists) throw new HttpsError('not-found', 'Unknown villa')
  const rates = sanitizeRates((ratesSnapshot.data() as { doc?: { rates?: unknown } } | undefined)?.doc?.rates)
  if (!rates) throw new HttpsError('failed-precondition', 'Rates are not set yet')
  const unit = unitSnapshot.data() ?? {}
  const type = sanitizeVillaTypes(settings?.villaTypes).find(item => item.id === unit.villaTypeId)
  const input = unitPricingInput(unitPricingSourceOf(unit), type ? villaTypeDefaults(type) : undefined)
  const sheet = priceVilla(input, rates)
  if (!sheet) throw new HttpsError('failed-precondition', 'No cost sheet: the built-up area could not be determined')

  const issuedAt = Date.now()
  const name = text(request.auth?.token?.name, 100) || actor.email
  const version = await db.runTransaction(async tx => {
    const existing = await tx.get(db.collection('cost_sheets').where('unitId', '==', unitId))
    const next = existing.docs.reduce((top, item) => Math.max(top, Number(item.data().version) || 0), 0) + 1
    const path = `cost-sheets/${unitId}/v${next}.pdf`
    // Create-only: a concurrent issue that picked the same number fails and is retried with the next one.
    // JSON round trip drops undefined values, which Firestore rejects.
    tx.create(db.doc(`cost_sheets/${unitId}_v${next}`), JSON.parse(JSON.stringify({
      unitId, version: next, issuedAt, issuedBy: actor.email, issuedByName: name, pdfPath: path,
      snapshot: { project: unit.project ?? '', unitNo: unit.unitNo ?? '', villaTypeId: type?.id ?? null, input, sheet },
      template: rates.costSheetTemplate ?? null,
    })))
    return next
  })

  const path = `cost-sheets/${unitId}/v${version}.pdf`
  const ref = db.doc(`cost_sheets/${unitId}_v${version}`)
  try {
    const pdf = await renderCostSheetPdf({
      project: text(unit.project, 120), unitNo: text(unit.unitNo, 40), villaType: type?.label, version, issuedOn: new Date(issuedAt).toISOString().slice(0, 10),
      sheet, plotArea: Number(input.plotArea) || 0, facing: text(unit.facing, 60), rates,
    })
    const bucket = getStorage().bucket()
    const token = randomUUID()
    await bucket.file(path).save(Buffer.from(pdf), { contentType: 'application/pdf', metadata: { metadata: { firebaseStorageDownloadTokens: token } } })
    return { id: `${unitId}_v${version}`, version, path, url: `https://firebasestorage.googleapis.com/v0/b/${bucket.name}/o/${encodeURIComponent(path)}?alt=media&token=${token}` }
  } catch (error) {
    // A version without a PDF would be a dead row in the list; the number is not reused only if the delete fails.
    await ref.delete().catch(() => undefined)
    console.error('issueCostSheet failed', unitId, error)
    throw new HttpsError('internal', 'Could not save the PDF. Try again.')
  }
})
