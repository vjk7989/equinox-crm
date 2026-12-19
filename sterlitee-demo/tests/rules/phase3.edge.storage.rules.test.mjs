import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { doc, setDoc } from 'firebase/firestore'
import { deleteObject, getBytes, getMetadata, ref, uploadBytes } from 'firebase/storage'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

// Phase 3 storage edges (A0.1): size and content-type boundaries, roles, deletes, odd paths.
const ADMIN = 'boss@example.com'
const MGR = 'manager@example.com'
const EXEC = 'exec@example.com'
const STRANGER = 'stranger@example.com'
const MB = 1024 * 1024
let env
const storageOf = (tokenEmail, verified = true) => env.authenticatedContext(tokenEmail.toLowerCase(), { email: tokenEmail, email_verified: verified }).storage()
const upload = (email, path, size = 1024, contentType = 'image/png') => uploadBytes(ref(storageOf(email), path), new Uint8Array(size), { contentType })
const sizeAsAdmin = async path => {
  let size = null
  await env.withSecurityRulesDisabled(async c => { size = (await c.storage().ref(path).getMetadata()).size })
  return size
}

describe.skipIf(!process.env.FIREBASE_STORAGE_EMULATOR_HOST)('storage.rules Phase 3 edge cases', () => {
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
    await env.withSecurityRulesDisabled(async c => {
      await setDoc(doc(c.firestore(), `allowlist/${ADMIN}`), { role: 'admin' })
      await setDoc(doc(c.firestore(), `allowlist/${MGR}`), { role: 'manager' })
      await setDoc(doc(c.firestore(), `allowlist/${EXEC}`), { role: 'executive' })
      await c.storage().ref('villa-types/t1/plan.png').put(new Uint8Array(10), { contentType: 'image/png' })
      await c.storage().ref('cost-sheets/v-1/sheet.pdf').put(new Uint8Array(10), { contentType: 'application/pdf' })
    })
  })

  describe('villa-types size boundaries', () => {
    it('a PDF of exactly 15 MB is allowed, one byte more is denied', async () => {
      await assertSucceeds(upload(ADMIN, 'villa-types/t1/brochure.pdf', 15 * MB, 'application/pdf'))
      await assertFails(upload(ADMIN, 'villa-types/t1/brochure2.pdf', 15 * MB + 1, 'application/pdf'))
    })
    it('15 MB - 1 byte image is allowed', async () => {
      await assertSucceeds(upload(ADMIN, 'villa-types/t1/a.jpg', 15 * MB - 1, 'image/jpeg'))
    })
    it('an empty image is allowed (no lower bound)', async () => {
      await assertSucceeds(upload(ADMIN, 'villa-types/t1/empty.png', 0))
    })
    it('overwriting an existing file with an oversize one is denied and the original stays', async () => {
      await assertFails(upload(ADMIN, 'villa-types/t1/plan.png', 15 * MB + 1))
      expect(await sizeAsAdmin('villa-types/t1/plan.png')).toBe(10)
    })
  })

  describe('villa-types content types', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp', 'application/pdf']) {
      it(`${type} is allowed`, async () => {
        await assertSucceeds(upload(ADMIN, 'villa-types/t1/f', 1024, type))
      })
    }
    for (const type of ['text/html', 'text/plain', 'application/octet-stream', 'application/pdfx', 'application/x-pdf', 'IMAGE/PNG', 'video/mp4', 'application/javascript']) {
      it(`${type} is denied`, async () => {
        await assertFails(upload(ADMIN, 'villa-types/t1/f', 1024, type))
      })
    }
    it('FLAG: image/svg+xml passes image/* although SVG can carry script', async () => {
      // Documents current behaviour against the AC (image/*); see report for the risk.
      await assertFails(upload(ADMIN, 'villa-types/t1/logo.svg', 1024, 'image/svg+xml'))
    })
  })

  describe('villa-types roles', () => {
    it('manager and executive cannot create or overwrite', async () => {
      await assertFails(upload(MGR, 'villa-types/t1/m.png'))
      await assertFails(upload(EXEC, 'villa-types/t1/plan.png'))
    })
    it('a stranger or unverified admin cannot write', async () => {
      await assertFails(upload(STRANGER, 'villa-types/t1/s.png'))
      await assertFails(uploadBytes(ref(storageOf(ADMIN, false), 'villa-types/t1/u.png'), new Uint8Array(8), { contentType: 'image/png' }))
    })
    it('an admin whose token email has capitals can write', async () => {
      await assertSucceeds(upload('Boss@Example.com', 'villa-types/t1/caps.png'))
    })
    it('owner can write', async () => {
      await assertSucceeds(upload('info@sterlitee.com', 'villa-types/t1/owner.png'))
    })
    it('manager, executive and a stranger cannot delete; admin can', async () => {
      await assertFails(deleteObject(ref(storageOf(MGR), 'villa-types/t1/plan.png')))
      await assertFails(deleteObject(ref(storageOf(EXEC), 'villa-types/t1/plan.png')))
      await assertFails(deleteObject(ref(storageOf(STRANGER), 'villa-types/t1/plan.png')))
      await assertSucceeds(deleteObject(ref(storageOf(ADMIN), 'villa-types/t1/plan.png')))
    })
    it('reads: staff yes, stranger / unverified / signed-out no', async () => {
      await assertSucceeds(getMetadata(ref(storageOf(MGR), 'villa-types/t1/plan.png')))
      await assertFails(getBytes(ref(storageOf(STRANGER), 'villa-types/t1/plan.png')))
      await assertFails(getBytes(ref(storageOf(EXEC, false), 'villa-types/t1/plan.png')))
      await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), 'villa-types/t1/plan.png')))
    })
  })

  describe('villa-types paths', () => {
    it('path traversal through typeId cannot overwrite a cost sheet', async () => {
      await assertFails(upload(ADMIN, 'villa-types/../cost-sheets/v-1/sheet.pdf', 1024, 'application/pdf'))
      expect(await sizeAsAdmin('cost-sheets/v-1/sheet.pdf')).toBe(10)
    })
    it('nested folders under a type and files without a type folder are denied', async () => {
      await assertFails(upload(ADMIN, 'villa-types/t1/sub/x.png'))
      await assertFails(upload(ADMIN, 'villa-types/x.png'))
    })
    it('a typeId of ".." is just a literal folder name and does not escape villa-types', async () => {
      try { await uploadBytes(ref(storageOf(ADMIN), 'villa-types/../evil.png'), new Uint8Array(8), { contentType: 'image/png' }) } catch { /* rejected is fine */ }
      let escaped = true
      await env.withSecurityRulesDisabled(async c => { escaped = await c.storage().ref('evil.png').getMetadata().then(() => true, () => false) })
      expect(escaped).toBe(false)
    })
  })

  describe('cost-sheets are read-only', () => {
    it('admin, owner and manager cannot create, overwrite or delete', async () => {
      await assertFails(upload(ADMIN, 'cost-sheets/v-1/sheet.pdf', 1024, 'application/pdf'))
      await assertFails(upload('info@sterlitee.com', 'cost-sheets/v-2/new.pdf', 1024, 'application/pdf'))
      await assertFails(deleteObject(ref(storageOf(MGR), 'cost-sheets/v-1/sheet.pdf')))
      await assertFails(deleteObject(ref(storageOf('info@sterlitee.com'), 'cost-sheets/v-1/sheet.pdf')))
    })
    it('reads: staff yes, stranger and signed-out no', async () => {
      await assertSucceeds(getBytes(ref(storageOf(MGR), 'cost-sheets/v-1/sheet.pdf')))
      await assertFails(getBytes(ref(storageOf(STRANGER), 'cost-sheets/v-1/sheet.pdf')))
      await assertFails(getBytes(ref(env.unauthenticatedContext().storage(), 'cost-sheets/v-1/sheet.pdf')))
    })
  })
})
