// Reads and writes shared by the partner callables and the approval handler.
import { getAuth } from 'firebase-admin/auth'
import type { Firestore, Transaction } from 'firebase-admin/firestore'
import { sanitizeLists, type ConfigItem } from '../crm/listsLib'
import { partnerSettings, type PartnerSettings } from './partnerSettingsLib'
import { OWNER_EMAIL } from '../lib'

const SETTINGS_PATH = 'shared_documents/crm_settings'

export type PartnerContext = { settings: PartnerSettings; list: ConfigItem[] }

export async function readContext(tx: Transaction, db: Firestore): Promise<PartnerContext> {
  const doc = (await tx.get(db.doc(SETTINGS_PATH))).data()?.doc as { partners?: unknown; lists?: unknown } | undefined
  return { settings: partnerSettings(doc?.partners), list: sanitizeLists(doc?.lists).channelPartners }
}

// updatedAt is what the settings page compares before saving, so it must move or an open page would overwrite this.
export function writeList(tx: Transaction, db: Firestore, channelPartners: ConfigItem[]): void {
  tx.set(db.doc(SETTINGS_PATH), { doc: { lists: { channelPartners } }, updatedAt: new Date().toISOString() }, { merge: true })
}

export async function adminEmails(db: Firestore): Promise<string[]> {
  return [...new Set([OWNER_EMAIL, ...(await db.collection('allowlist').where('role', '==', 'admin').get()).docs.map(doc => doc.id)])]
}

// The record is closed first: portal calls read it, so access ends even if Firebase Auth cannot be reached.
export async function revokeLogins(db: Firestore, partnerId: string, by: string): Promise<void> {
  const logins = (await db.collection('partner_logins').where('partnerId', '==', partnerId).get()).docs
  for (const login of logins) {
    await login.ref.update({ active: false, sessionsAfter: Math.floor(Date.now() / 1000), updatedBy: by })
    try {
      await getAuth().updateUser(login.id, { disabled: true })
      await getAuth().revokeRefreshTokens(login.id)
    } catch (error) {
      console.warn('revokeLogins: could not close the Auth account', login.id, error)
    }
  }
}
