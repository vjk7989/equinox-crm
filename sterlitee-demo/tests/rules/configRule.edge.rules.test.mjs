import { readFileSync } from 'node:fs'
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteField, doc, setDoc, updateDoc } from 'firebase/firestore'
import { afterAll, beforeAll, beforeEach, describe, it } from 'vitest'

const OWNER = 'info@sterlitee.com'
const ADMIN = 'boss@example.com'
const MANAGER = 'manager@example.com'
const EXEC = 'e@example.com'
let env
const as = email => env.authenticatedContext(email, { email, email_verified: true }).firestore()
const lead = (who, id) => doc(as(who), `crm_leads/${id}`)

// MISSING: no config field (201 of 219 live leads). EMPTY: config '' (9 live leads). HAS: a valid config. OTHER: someone else's lead.
beforeAll(async () => {
  env = await initializeTestEnvironment({ projectId: 'demo-regal-park', firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8') } })
})
afterAll(async () => { await env?.cleanup() })
beforeEach(async () => {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async context => {
    const db = context.firestore()
    for (const [email, role] of [[ADMIN, 'admin'], [MANAGER, 'manager'], [EXEC, 'executive']]) await setDoc(doc(db, `allowlist/${email}`), { role })
    const row = { name: 'Pandurangan', exec: 'E', execEmail: EXEC, phone: '9876543210', status: 'Negotiation', created: new Date('2026-11-14') }
    await setDoc(doc(db, 'crm_leads/MISSING'), row)
    await setDoc(doc(db, 'crm_leads/EMPTY'), { ...row, config: '' })
    await setDoc(doc(db, 'crm_leads/HAS'), { ...row, config: '3BHK' })
    await setDoc(doc(db, 'crm_leads/OTHER'), { ...row, exec: 'O', execEmail: 'other@example.com' })
    await setDoc(doc(db, 'crm_leads/BADPHONE'), { ...row, phone: '12345' })
  })
})

describe('updates that leave config untouched', () => {
  for (const id of ['MISSING', 'EMPTY']) {
    describe(id, () => {
      it.each([OWNER, ADMIN, MANAGER])('%s can reassign with a reason', async who => {
        await assertSucceeds(updateDoc(lead(who, id), { exec: 'Sudeep', execEmail: 'sudeep@example.com', reassignReason: 'attended by sudeep', updatedBy: who }))
      })
      it.each([OWNER, ADMIN, MANAGER, EXEC])('%s can change status', async who => {
        await assertSucceeds(updateDoc(lead(who, id), { status: 'Site visit', updatedBy: who }))
      })
      it.each([ADMIN, MANAGER])('%s can pin a band', async who => {
        await assertSucceeds(updateDoc(lead(who, id), { scoreBandPin: 'hot', updatedBy: who }))
      })
      it.each([ADMIN, MANAGER, EXEC])('%s can edit a plain field', async who => {
        await assertSucceeds(updateDoc(lead(who, id), { name: 'Pandurangan K', budget: '3cr', updatedBy: who }))
      })
      it.each([ADMIN, MANAGER])('%s can edit a custom value', async who => {
        await assertSucceeds(updateDoc(lead(who, id), { custom: { tower: 'A' }, updatedBy: who }))
      })
      // Bug: firestore.rules:119-122 for an own-only executive changing `custom` on a config-less lead exceeds the 1000-expression
      // limit (emulator: "maximum of 1000 expressions"); the same write on a lead with a config passes, so the new config branch
      // at :120 tips it over. Fix: cut the evaluation cost, e.g. bind `let keys = request.resource.data.diff(resource.data).affectedKeys();`
      // and `let own = ownOnly();` once in a helper function and reuse them, instead of re-running diff()/myRole() get() per helper.
      it('the owning executive can edit a custom value', async () => {
        await assertSucceeds(updateDoc(lead(EXEC, id), { custom: { tower: 'A' }, updatedBy: EXEC }))
      })
      it('the owning executive cannot pin or give a reason (bulk-only still holds)', async () => {
        await assertFails(updateDoc(lead(EXEC, id), { scoreBandPin: 'hot', updatedBy: EXEC }))
        await assertFails(updateDoc(lead(EXEC, id), { reassignReason: 'x', updatedBy: EXEC }))
      })
    })
  }
  it('rewriting config: \'\' with the same value is unchanged and passes', async () => {
    await assertSucceeds(updateDoc(lead(ADMIN, 'EMPTY'), { config: '', status: 'Won', updatedBy: ADMIN }))
  })
  it('deleting config on a lead that never had it is a no-op and passes', async () => {
    await assertSucceeds(updateDoc(lead(ADMIN, 'MISSING'), { config: deleteField(), status: 'Won', updatedBy: ADMIN }))
    await assertSucceeds(updateDoc(lead(EXEC, 'MISSING'), { config: deleteField(), updatedBy: EXEC }))
  })
})

describe('config cannot be blanked or made invalid', () => {
  it.each([ADMIN, MANAGER, EXEC])('%s cannot set config to \'\' on a lead that has one', async who => {
    await assertFails(updateDoc(lead(who, 'HAS'), { config: '', updatedBy: who }))
  })
  it.each([ADMIN, MANAGER, EXEC])('%s cannot set config to \'\' on a lead that lacks one', async who => {
    await assertFails(updateDoc(lead(who, 'MISSING'), { config: '', updatedBy: who }))
  })
  it.each(['HAS', 'EMPTY'])('cannot set config to null on %s', async id => {
    await assertFails(updateDoc(lead(ADMIN, id), { config: null, updatedBy: ADMIN }))
  })
  it.each(['HAS', 'EMPTY', 'MISSING'])('cannot set config to a number on %s', async id => {
    await assertFails(updateDoc(lead(ADMIN, id), { config: 5, updatedBy: ADMIN }))
    await assertFails(updateDoc(lead(ADMIN, id), { config: 0, updatedBy: ADMIN }))
  })
  it.each(['HAS', 'EMPTY', 'MISSING'])('cannot set config to a list or map on %s', async id => {
    await assertFails(updateDoc(lead(ADMIN, id), { config: ['3BHK'], updatedBy: ADMIN }))
    await assertFails(updateDoc(lead(ADMIN, id), { config: { a: 1 }, updatedBy: ADMIN }))
  })
  it.each([ADMIN, MANAGER, EXEC])('%s cannot remove config when it holds a value', async who => {
    await assertFails(updateDoc(lead(who, 'HAS'), { config: deleteField(), updatedBy: who }))
  })
  // Bug: firestore.rules:120 accepts null when the lead has no config, because get('config', null) == null on both sides.
  // Fix: replace the "== resource...get('config', null)" branch with !request.resource.data.diff(resource.data).affectedKeys().hasAny(['config']).
  it('cannot set config to null on a lead that lacks one', async () => {
    await assertFails(updateDoc(lead(ADMIN, 'MISSING'), { config: null, updatedBy: ADMIN }))
  })
  // Bug: firestore.rules:79 isNonEmptyString only checks size() > 0, so '   ' counts as a valid config (also via leadFieldsOk on create).
  // Fix: isNonEmptyString(v) { return v is string && v.trim().size() > 0; } (or a configOk helper used at :120 and in leadFieldsOk).
  it.each(['HAS', 'EMPTY', 'MISSING'])('cannot set whitespace-only config on %s', async id => {
    await assertFails(updateDoc(lead(ADMIN, id), { config: '   ', updatedBy: ADMIN }))
  })
})

describe('adding a valid config', () => {
  it.each([ADMIN, MANAGER, EXEC])('%s can add config to a lead that lacks one', async who => {
    await assertSucceeds(updateDoc(lead(who, 'MISSING'), { config: '2BHK', updatedBy: who }))
  })
  it.each([ADMIN, MANAGER, EXEC])('%s can fill an empty config', async who => {
    await assertSucceeds(updateDoc(lead(who, 'EMPTY'), { config: '2BHK', updatedBy: who }))
  })
  it('a one-character config is accepted (lower boundary)', async () => {
    await assertSucceeds(updateDoc(lead(ADMIN, 'MISSING'), { config: 'S', updatedBy: ADMIN }))
  })
})

describe('the rest of the update rule still holds on config-less leads', () => {
  it.each(['MISSING', 'EMPTY'])('exec cannot be blanked or removed on %s', async id => {
    await assertFails(updateDoc(lead(ADMIN, id), { exec: '', updatedBy: ADMIN }))
    await assertFails(updateDoc(lead(ADMIN, id), { exec: deleteField(), updatedBy: ADMIN }))
    await assertFails(updateDoc(lead(ADMIN, id), { exec: 7, updatedBy: ADMIN }))
  })
  it('an executive cannot touch someone else\'s lead', async () => {
    await assertFails(updateDoc(lead(EXEC, 'OTHER'), { status: 'Won', updatedBy: EXEC }))
    await assertFails(updateDoc(lead(EXEC, 'OTHER'), { config: '2BHK', updatedBy: EXEC }))
  })
  it('an executive cannot hand their own lead to someone else', async () => {
    await assertFails(updateDoc(lead(EXEC, 'MISSING'), { exec: 'O', execEmail: 'other@example.com', updatedBy: EXEC }))
  })
  it('reasonOk: 300 chars passes, 301 or non-string fails', async () => {
    await assertSucceeds(updateDoc(lead(ADMIN, 'MISSING'), { reassignReason: 'r'.repeat(300), updatedBy: ADMIN }))
    await assertFails(updateDoc(lead(ADMIN, 'MISSING'), { reassignReason: 'r'.repeat(301), updatedBy: ADMIN }))
    await assertFails(updateDoc(lead(ADMIN, 'EMPTY'), { reassignReason: 42, updatedBy: ADMIN }))
  })
  it('archive is admin only', async () => {
    await assertFails(updateDoc(lead(MANAGER, 'MISSING'), { archived: true, archivedBy: MANAGER, updatedBy: MANAGER }))
    await assertFails(updateDoc(lead(EXEC, 'EMPTY'), { archived: true, updatedBy: EXEC }))
    await assertSucceeds(updateDoc(lead(ADMIN, 'MISSING'), { archived: true, archivedBy: ADMIN, updatedBy: ADMIN }))
  })
  it.each(['MISSING', 'EMPTY'])('created is immutable on %s', async id => {
    await assertFails(updateDoc(lead(ADMIN, id), { created: new Date('2026-12-20'), updatedBy: ADMIN }))
    await assertFails(updateDoc(lead(ADMIN, id), { created: deleteField(), updatedBy: ADMIN }))
  })
  it('updatedBy must still be the signed-in user', async () => {
    await assertFails(updateDoc(lead(MANAGER, 'MISSING'), { status: 'Won', updatedBy: ADMIN }))
  })
  it('a legacy bad phone stays editable when the phone is untouched', async () => {
    await assertSucceeds(updateDoc(lead(ADMIN, 'BADPHONE'), { status: 'Won', updatedBy: ADMIN }))
  })
  it('a bad new phone is still rejected on a config-less lead', async () => {
    await assertFails(updateDoc(lead(ADMIN, 'MISSING'), { phone: '123', updatedBy: ADMIN }))
  })
  // Bug: firestore.rules:121 runs leadFieldsOk when the phone changes, and leadFieldsOk (:90-91) also demands a non-empty config,
  // so correcting the phone on any of the 210 config-less leads is denied even though config is untouched.
  // Fix: at :121 check only the phone shape (e.g. a phoneOk(data) helper split out of leadFieldsOk) instead of leadFieldsOk.
  it.each(['MISSING', 'EMPTY'])('a valid phone edit passes on %s', async id => {
    await assertSucceeds(updateDoc(lead(ADMIN, id), { phone: '9123456780', updatedBy: ADMIN }))
  })
})
