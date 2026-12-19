import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { deleteObject, getBytes, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

// J0.1 edges (storage): the desk reads and writes no files, portraits included; staff keep their access; exec own-only on portraits.
const DESK = 'desk@example.com'
const ADMIN = 'boss@example.com'
const MGR = 'mgr@example.com'
const EXEC = 'exec@example.com'
const EXEC2 = 'exec2@example.com'
const ACC = 'acc@example.com'
const HR = 'hr@example.com'
const OWNER = 'info@sterlitee.com'
let env
const storageOf = email => env.authenticatedContext(email, { email, email_verified: true }).storage()
const read = (email, path) => getBytes(ref(storageOf(email), path))
const upload = (email, path, contentType) => uploadBytes(ref(storageOf(email), path), new Uint8Array(10), { contentType })
const settings = permissions => env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'shared_documents/crm_settings'), { doc: { permissions } }))

const FILES = [
  ['gre-portraits/c1/portrait.jpg', 'image/jpeg'],
  ['gre-portraits/cdesk/portrait.jpg', 'image/jpeg'],
  ['gre-portraits/nodoc/portrait.jpg', 'image/jpeg'],
  ['call-recordings/l1/a.mp3', 'audio/mpeg'],
  ['inventory/map.png', 'image/png'],
  ['villa-types/T1/brochure.pdf', 'application/pdf'],
  ['cost-sheets/u1/sheet.pdf', 'application/pdf'],
  ['custom/leads/l1/f1/doc.pdf', 'application/pdf'],
  ['questionnaire/r1/q1/a.png', 'image/png'],
  ['hr/e1/documents/pan.pdf', 'application/pdf'],
  ['hr/notices/n1/notice.pdf', 'application/pdf'],
  ['hr/candidates/k1/cv.pdf', 'application/pdf'],
]

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules GRE desk edges', () => {
  beforeAll(async () => {
    env = await initializeTestEnvironment({
      projectId: 'demo-regal-park',
      firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') },
      storage: { rules: readFileSync(new URL('../../storage.rules', import.meta.url), 'utf8') },
    })
  })
  afterAll(async () => { await env?.cleanup() })
  beforeEach(async () => {
    await env.clearFirestore()
    await env.clearStorage()
    await env.withSecurityRulesDisabled(async ctx => {
      const db = ctx.firestore()
      for (const [e, role] of [[DESK, 'gre-desk'], [ADMIN, 'admin'], [MGR, 'manager'], [EXEC, 'executive'], [EXEC2, 'executive'], [ACC, 'accounts'], [HR, 'hr']]) await setDoc(doc(db, `allowlist/${e}`), { role })
      await setDoc(doc(db, 'gre_checkins/c1'), { execEmail: EXEC })
      await setDoc(doc(db, 'gre_checkins/cdesk'), { execEmail: DESK, deskEmail: DESK })
      await setDoc(doc(db, 'crm_leads/l1'), { execEmail: DESK })
      await setDoc(doc(db, 'hr_employees/e1'), { email: EXEC })
      for (const [path, contentType] of FILES) await ctx.storage().ref(path).put(new Uint8Array(10), { contentType })
    })
  })

  it('gre-desk reads no file at all, including a portrait of a check-in assigned to it', async () => {
    for (const [path] of FILES) await assertFails(read(DESK, path))
  })
  it('gre-desk stays denied on portraits when the admin adds it to the read roles and clears own-only', async () => {
    await settings({ crmReadRoles: ['admin', 'manager', 'executive', 'accounts', 'gre-desk'], ownOnlyRoles: [] })
    await assertFails(read(DESK, 'gre-portraits/c1/portrait.jpg'))
    await assertFails(read(DESK, 'gre-portraits/cdesk/portrait.jpg'))
    await assertFails(read(DESK, 'custom/leads/l1/f1/doc.pdf'))
  })
  it('gre-desk uploads and deletes nothing', async () => {
    await assertFails(upload(DESK, 'gre-portraits/cdesk/portrait.jpg', 'image/jpeg'))
    await assertFails(upload(DESK, 'gre-portraits/new/portrait.jpg', 'image/jpeg'))
    await assertFails(upload(DESK, 'call-recordings/l1/b.mp3', 'audio/mpeg'))
    await assertFails(upload(DESK, 'custom/leads/l1/f1/x.pdf', 'application/pdf'))
    await assertFails(upload(DESK, 'inventory/x.png', 'image/png'))
    await assertFails(deleteObject(ref(storageOf(DESK), 'call-recordings/l1/a.mp3')))
    await assertFails(deleteObject(ref(storageOf(DESK), 'gre-portraits/cdesk/portrait.jpg')))
  })
  it('portraits: owner, admin, manager and accounts read all; an executive only its own check-in', async () => {
    for (const who of [OWNER, ADMIN, MGR, ACC]) await assertSucceeds(read(who, 'gre-portraits/c1/portrait.jpg'))
    await assertSucceeds(read(EXEC, 'gre-portraits/c1/portrait.jpg'))
    await assertFails(read(EXEC2, 'gre-portraits/c1/portrait.jpg'))
    await assertFails(read(EXEC, 'gre-portraits/cdesk/portrait.jpg'))
  })
  it('an executive cannot read a portrait whose check-in doc is missing', async () => {
    await assertFails(read(EXEC, 'gre-portraits/nodoc/portrait.jpg'))
    await assertSucceeds(read(ADMIN, 'gre-portraits/nodoc/portrait.jpg'))
  })
  it('HR (not a CRM read role) and unverified or anonymous callers read no portraits', async () => {
    await assertFails(read(HR, 'gre-portraits/c1/portrait.jpg'))
    await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), 'gre-portraits/c1/portrait.jpg')))
    await assertFails(getBytes(ref(env.authenticatedContext(EXEC, { email: EXEC, email_verified: false }).storage(), 'gre-portraits/c1/portrait.jpg')))
  })
  it('the admin own-only setting widens executives to all portraits', async () => {
    await settings({ crmReadRoles: ['admin', 'manager', 'executive', 'accounts'], ownOnlyRoles: [] })
    await assertSucceeds(read(EXEC2, 'gre-portraits/c1/portrait.jpg'))
  })
  it('nobody uploads or deletes portraits from the client, not even the owner', async () => {
    for (const who of [OWNER, ADMIN, MGR, EXEC]) {
      await assertFails(upload(who, 'gre-portraits/c1/portrait.jpg', 'image/jpeg'))
      await assertFails(deleteObject(ref(storageOf(who), 'gre-portraits/c1/portrait.jpg')))
    }
  })
  it('staff file access is unchanged', async () => {
    await assertSucceeds(read(EXEC, 'call-recordings/l1/a.mp3'))
    await assertSucceeds(upload(EXEC, 'call-recordings/l1/c.mp3', 'audio/mpeg'))
    await assertSucceeds(read(EXEC2, 'inventory/map.png'))
    await assertSucceeds(read(MGR, 'villa-types/T1/brochure.pdf'))
    await assertSucceeds(read(EXEC, 'hr/notices/n1/notice.pdf'))
    await assertSucceeds(read(EXEC, 'hr/e1/documents/pan.pdf'))
    await assertSucceeds(read(ADMIN, 'questionnaire/r1/q1/a.png'))
  })
})
