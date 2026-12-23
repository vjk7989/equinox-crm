// The four pages keep their own role lists; each save copies one list into the shared settings beside the others.
import { beforeEach, expect, it, vi } from 'vitest'
import { docs, firestoreMock, reset } from './partners/occFirestore.testutil'
import { publishPageRoles } from './pageRoles'

const db = firestoreMock.getFirestore() as never as Parameters<typeof publishPageRoles>[1]
type Field = Parameters<typeof publishPageRoles>[2]
const FIELDS: Field[] = ['privacyRoles', 'legalRoles', 'purchaseRoles', 'constructionRoles']
const publish = (field: Field, roles: string[]) => (db as any).runTransaction(async (tx: never) => { publishPageRoles(tx, db, field, roles) })
const permissions = () => (docs.get('shared_documents/crm_settings') as any).doc.permissions
vi.mock('firebase-admin/firestore', () => firestoreMock)

beforeEach(() => { reset(); docs.set('shared_documents/crm_settings', { doc: { permissions: { pricingRoles: ['manager'], landing: { hr: 'legal' } }, lists: { projects: [{ id: 'P' }] } }, updatedAt: 'old' }) })

it('four pages saved together all stay, with everything else', async () => {
  await Promise.all(FIELDS.map((field, index) => publish(field, [`role${index}`, 'hr'])))
  expect(permissions()).toEqual({ pricingRoles: ['manager'], landing: { hr: 'legal' }, privacyRoles: ['role0', 'hr'], legalRoles: ['role1', 'hr'], purchaseRoles: ['role2', 'hr'], constructionRoles: ['role3', 'hr'] })
  expect((docs.get('shared_documents/crm_settings') as any).doc.lists).toEqual({ projects: [{ id: 'P' }] })
  expect(docs.get('shared_documents/crm_settings')!.updatedAt).not.toBe('old')
})
it('an emptied construction list is emptied, not merged with the old one', async () => {
  await publish('constructionRoles', ['hr', 'manager'])
  await publish('constructionRoles', [])
  expect(permissions().constructionRoles).toEqual([])
})
