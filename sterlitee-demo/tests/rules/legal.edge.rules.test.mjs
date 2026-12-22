// R8: no browser reaches legal records or files, whatever the role, list, path, size or type; only its own reminder is readable.
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, limit, orderBy, query, setDoc, updateDoc, where } from 'firebase/firestore'
import { deleteObject, getBytes, getMetadata, listAll, ref, updateMetadata, uploadBytes } from 'firebase/storage'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, it } from 'vitest'

const ROLES = ['admin', 'manager', 'executive', 'accounts', 'hr', 'gre-desk', 'site-clerk']
const mail = role => `${role}@example.com`
const CLOSED = ['legal_settings', 'legal_docs', 'legal_access_log', 'legal_obligations', 'legal_cases', 'legal_reminders']
const FILE = 'legal/open/11111111-1111-4111-8111-111111111111.pdf'
const HIDDEN = 'legal/hidden/22222222-2222-4222-8222-222222222222.pdf'
const PDF = { contentType: 'application/pdf' }
let env
const token = (email, extra = {}) => env.authenticatedContext(email, { email, email_verified: true, ...extra })
// Everyone a browser can be. Each role also stands in every list an admin can put a role in, and is named on the hidden record.
const PEOPLE = [
  ...ROLES.map(role => [role, () => token(mail(role))]),
  ['the business owner', () => token('info@sterlitee.com')],
  ['a signed-out person', () => env.unauthenticatedContext()],
  ['an unverified admin address', () => token(mail('admin'), { email_verified: false })],
  ['a stranger with a verified address', () => token('nobody@example.com')],
  ['a customer in the portal', () => token(mail('admin'), { portalCustomerId: 'c1' })],
  ['a partner in the portal', () => token(mail('admin'), { portalPartnerId: 'p1' })],
  ['a password-only account through Google', () => token(mail('admin'), { passwordOnly: true, firebase: { sign_in_provider: 'google.com' } })],
]

beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync('firestore.rules', 'utf8') }, storage: { rules: readFileSync('storage.rules', 'utf8') } })
  await env.clearFirestore()
  await env.clearStorage()
  await env.withSecurityRulesDisabled(async inside => {
    const db = inside.firestore()
    const allowed = [...ROLES.map(mail), 'info@sterlitee.com']
    for (const role of ROLES) await setDoc(doc(db, `allowlist/${mail(role)}`), { role })
    const everyone = Object.fromEntries(['legalRoles', 'privacyRoles', 'marketingRoles', 'financeRoles', 'pricingRoles', 'crmReadRoles', 'bookingRoles', 'releaseRoles'].map(key => [key, ROLES]))
    await setDoc(doc(db, 'shared_documents/crm_settings'), { doc: { permissions: { ...everyone, ownOnlyRoles: [] } } })
    await setDoc(doc(db, 'legal_settings/main'), { viewRoles: ROLES, manageRoles: ROLES })
    for (const name of CLOSED) {
      await setDoc(doc(db, `${name}/open`), { title: 'Open', restricted: false, allowed: [], execEmail: mail('manager') })
      await setDoc(doc(db, `${name}/hidden`), { title: 'Hidden', restricted: true, allowed, owners: allowed })
      await setDoc(doc(db, `${name}/hidden/history/3`), { changes: [] })
    }
    for (const role of ROLES) await setDoc(doc(db, `notifications/n-${role}`), { toEmail: mail(role), kind: 'legal_reminder', leadId: '', title: 'A legal reminder needs your attention', at: '2027-01-01', read: false })
    for (const path of [FILE, HIDDEN]) await uploadBytes(ref(inside.storage(), path), new Uint8Array([0x25, 0x50, 0x44, 0x46]), PDF)
  })
})
afterAll(async () => { await env?.cleanup() })

describe.each(PEOPLE)('%s', (_, who) => {
  it('reads, finds, writes and deletes no legal record, open or restricted, nor its history', async () => {
    const db = who().firestore()
    for (const name of CLOSED) {
      for (const id of ['open', 'hidden', 'missing', 'main', 'hidden/history/3']) {
        const target = doc(db, `${name}/${id}`)
        await assertFails(getDoc(target))
        await assertFails(setDoc(target, { restricted: false }))
        await assertFails(setDoc(target, { allowed: [] }, { merge: true }))
        await assertFails(deleteDoc(target))
      }
      await assertFails(updateDoc(doc(db, `${name}/hidden`), { restricted: false }))
      for (const filter of [[], [limit(1)], [where('restricted', '==', false)], [where('allowed', 'array-contains', mail('manager'))]]) await assertFails(getDocs(query(collection(db, name), ...filter)))
    }
    await assertFails(getDocs(collectionGroup(db, 'history')))
  })

  it('reads, lists, changes and deletes no legal file', async () => {
    const storage = who().storage()
    for (const path of [FILE, HIDDEN, 'legal/hidden/missing.pdf']) {
      const file = ref(storage, path)
      await assertFails(getBytes(file))
      await assertFails(getMetadata(file))
      await assertFails(updateMetadata(file, { customMetadata: { a: 'b' } }))
      await assertFails(deleteObject(file))
      await assertFails(uploadBytes(file, new Uint8Array([1]), PDF))
    }
    for (const folder of ['legal', 'legal/hidden']) await assertFails(listAll(ref(storage, folder)))
  })
})

describe('an upload that skips the signed link, even by the business owner', () => {
  const put = (path, bytes, meta) => assertFails(uploadBytes(ref(token('info@sterlitee.com').storage(), path), new Uint8Array(bytes), meta))
  it.each([['empty', 0], ['one byte', 1], ['just over 25 MB', 25 * 1024 * 1024 + 1]])('is refused when %s', async (_, size) => { await put('legal/open/new.pdf', size, PDF) })
  it.each(['image/png', 'image/jpeg', 'text/html', 'image/svg+xml', 'application/x-msdownload', ''])('is refused with type %j', async contentType => { await put('legal/open/new.png', 4, contentType ? { contentType } : {}) })
  it.each(['legal/new.pdf', 'legal/a/b/c/d.pdf', 'legal/main/x.pdf', 'Legal/open/x.pdf', 'legal_docs/open/x.pdf', 'custom/legal/open/f/x.pdf', 'custom/legal_docs/open/f/x.pdf', 'custom/cases/hidden/f/x.pdf', 'legal.pdf'])('is refused at %s', async path => { await put(path, 4, PDF) })
})

describe('a legal reminder in the bell', () => {
  it('is read by the person it is for, who may only mark it read', async () => {
    const db = token(mail('manager')).firestore()
    await assertSucceeds(getDoc(doc(db, 'notifications/n-manager')))
    await assertSucceeds(getDocs(query(collection(db, 'notifications'), where('toEmail', '==', mail('manager')), orderBy('at', 'desc'), limit(30))))
    await assertFails(updateDoc(doc(db, 'notifications/n-manager'), { title: 'x' }))
    await assertFails(setDoc(doc(db, 'notifications/n-new'), { toEmail: mail('manager'), kind: 'legal_reminder', title: 'x', at: '', read: false }))
    await assertSucceeds(updateDoc(doc(db, 'notifications/n-manager'), { read: true }))
  })
  it('is seen by nobody else, admin and owner included, so nobody learns whom a restricted record concerns', async () => {
    for (const [name, who] of PEOPLE.filter(([label]) => label !== 'manager')) {
      const db = who().firestore()
      await assertFails(getDoc(doc(db, 'notifications/n-manager')), name)
      await assertFails(getDocs(query(collection(db, 'notifications'), where('kind', '==', 'legal_reminder'))))
    }
  })
})

describe('the page list', () => {
  it('cannot be given to a role by staff writing the CRM settings', async () => {
    for (const role of ROLES.filter(item => item !== 'admin')) await assertFails(setDoc(doc(token(mail(role)).firestore(), 'shared_documents/crm_settings'), { doc: { permissions: { legalRoles: [role] } } }, { merge: true }))
  })
})
