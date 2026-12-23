// R9: vendor papers are read and added by admins and buying roles only, once each, within size and type; the purchasing records
// are closed to every browser.
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, limit, query, setDoc } from 'firebase/firestore'
import { deleteObject, getBytes, getMetadata, listAll, ref, updateMetadata, uploadBytes } from 'firebase/storage'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const ROLES = ['admin', 'purchase', 'engineer', 'viewer', 'store', 'manager', 'executive', 'accounts', 'hr', 'gre-desk']
const mail = role => `${role}@example.com`
const CLOSED = ['procurement_settings', 'proc_items', 'requisitions', 'rfqs', 'quotes', 'purchase_orders', 'grns', 'stock_moves', 'stock_levels', 'stock_keys', 'vendor_kyc']
const PDF = { contentType: 'application/pdf' }
const KEPT = 'vendors/v1/kept.pdf'
const MB10 = 10 * 1024 * 1024
let env
let count = 0
const token = (email, extra = {}) => env.authenticatedContext(email, { email, email_verified: true, ...extra })
const named = role => token(mail(role))
const fresh = (ending = 'pdf') => `vendors/v1/f${count += 1}.${ending}`
const bytes = size => new Uint8Array(size)
const settings = data => env.withSecurityRulesDisabled(inside => setDoc(doc(inside.firestore(), 'procurement_settings/main'), data))
const LISTS = { requestRoles: ['engineer'], buyRoles: ['purchase'], viewRoles: ['viewer'], storeRoles: ['store'] }
const OUTSIDE = [
  ...ROLES.filter(role => !['admin', 'purchase'].includes(role)).map(role => [role, () => named(role)]),
  ['a signed-out person', () => env.unauthenticatedContext()],
  ['a buyer with an unverified address', () => token(mail('purchase'), { email_verified: false })],
  ['a stranger', () => token('nobody@example.com')],
  ['a customer in the portal', () => token(mail('purchase'), { portalCustomerId: 'c1' })],
  ['a partner in the portal', () => token(mail('admin'), { portalPartnerId: 'p1' })],
  ['a password-only buyer through Google', () => token(mail('purchase'), { passwordOnly: true, firebase: { sign_in_provider: 'google.com' } })],
]

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync('firestore.rules', 'utf8') }, storage: { rules: readFileSync('storage.rules', 'utf8') } })
  await env.clearFirestore()
  await env.clearStorage()
  await env.withSecurityRulesDisabled(async inside => {
    const db = inside.firestore()
    for (const role of ROLES) await setDoc(doc(db, `allowlist/${mail(role)}`), { role })
    await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { purchaseRoles: ROLES, marketingRoles: ROLES, financeRoles: ['admin', 'accounts'] } } })
    for (const name of CLOSED) { await setDoc(doc(db, `${name}/x`), { a: 1 }); await setDoc(doc(db, `${name}/x/history/1`), { a: 1 }) }
    await uploadBytes(ref(inside.storage(), KEPT), bytes(4), PDF)
  })
})
beforeEach(() => settings(LISTS))
afterAll(async () => { await env?.cleanup() })

const blocked = async storage => {
  for (const path of [KEPT, 'vendors/v1/missing.pdf']) {
    const file = ref(storage, path)
    await assertFails(getBytes(file))
    await assertFails(getMetadata(file))
    await assertFails(updateMetadata(file, { customMetadata: { a: 'b' } }))
    await assertFails(deleteObject(file))
  }
  await assertFails(listAll(ref(storage, 'vendors/v1')))
  await assertFails(uploadBytes(ref(storage, fresh()), bytes(4), PDF))
}

describe('vendor papers', () => {
  it.each(OUTSIDE)('are closed to %s', async (_, who) => { await blocked(who().storage()) })

  it.each([['admin', () => named('admin')], ['the business owner', () => token('info@sterlitee.com')], ['a buyer', () => named('purchase')]])('%s adds and reads, but never replaces, relabels or deletes', async (_, who) => {
    const storage = who().storage()
    const file = ref(storage, fresh())
    await assertSucceeds(uploadBytes(file, bytes(4), PDF))
    await assertSucceeds(getBytes(file))
    for (const path of [file.fullPath, KEPT]) {
      await assertFails(uploadBytes(ref(storage, path), bytes(5), PDF))
      await assertFails(updateMetadata(ref(storage, path), { contentType: 'text/html' }))
      await assertFails(deleteObject(ref(storage, path)))
    }
  })
  it('take 10 MB and not one byte more', async () => {
    const storage = named('purchase').storage()
    await assertSucceeds(uploadBytes(ref(storage, fresh()), bytes(MB10), PDF))
    await assertFails(uploadBytes(ref(storage, fresh()), bytes(MB10 + 1), PDF))
  })
  it.each([['application/pdf', true], ['image/jpeg', true], ['image/png', true], ['image/svg+xml', false], ['text/html', false], ['image/webp', false], ['application/zip', false], ['application/pdf; x=1', false], ['', false]])('type %j: %s, admin too', async (contentType, fine) => {
    for (const role of ['purchase', 'admin']) await (fine ? assertSucceeds : assertFails)(uploadBytes(ref(named(role).storage(), fresh('bin')), bytes(4), contentType ? { contentType } : {}))
  })
  it.each(['vendors/x.pdf', 'vendors/v1/sub/x.pdf', 'Vendors/v1/x.pdf', 'vendor_kyc/v1/x.pdf', 'vendors.pdf'])('go nowhere else: %s', async path => {
    await assertFails(uploadBytes(ref(named('admin').storage(), path), bytes(4), PDF))
  })

  it.each([[{}], [{ buyRoles: [] }], [{ buyRoles: null }], [{ buyRoles: 'purchase' }], [{ buyRoles: ['Purchase'] }]])('are for admins alone while the settings are %j', async data => {
    await settings(data)
    await blocked(named('purchase').storage())
    await assertSucceeds(getBytes(ref(named('admin').storage(), KEPT)))
  })
  it('are for admins alone before purchasing is set up, and no longer for a role taken off', async () => {
    await assertSucceeds(getBytes(ref(named('purchase').storage(), KEPT)))
    await settings({ ...LISTS, buyRoles: ['manager'] })
    await blocked(named('purchase').storage())
    await assertSucceeds(getBytes(ref(named('manager').storage(), KEPT)))
    await env.withSecurityRulesDisabled(inside => deleteDoc(doc(inside.firestore(), 'procurement_settings/main')))
    await blocked(named('purchase').storage())
    await assertSucceeds(getBytes(ref(named('admin').storage(), KEPT)))
  })
  it('stay closed to the front desk even when it is listed as a buyer', async () => {
    await settings({ buyRoles: ['gre-desk'] })
    await blocked(named('gre-desk').storage())
  })
})

describe('purchasing records', () => {
  it.each([...OUTSIDE, ['admin', () => named('admin')], ['a buyer', () => named('purchase')], ['the business owner', () => token('info@sterlitee.com')]])('are closed to %s', async (_, who) => {
    const db = who().firestore()
    for (const name of CLOSED) {
      for (const id of ['x', 'missing', 'main', 'x/history/1']) {
        await assertFails(getDoc(doc(db, `${name}/${id}`)))
        await assertFails(setDoc(doc(db, `${name}/${id}`), { a: 2 }, { merge: true }))
        await assertFails(deleteDoc(doc(db, `${name}/${id}`)))
      }
      await assertFails(getDocs(query(collection(db, name), limit(1))))
    }
    await assertFails(getDocs(collectionGroup(db, 'history')))
  })
})
