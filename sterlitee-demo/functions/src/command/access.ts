// What firestore.rules let this person read, for totals, reports and search.
import type { Firestore } from 'firebase-admin/firestore'
import { loadFinanceRoles } from '../finance/financeAccess'
import type { Actor } from '../hr/auth'
import { securitySettings } from '../security/securitySettingsLib'

type Doc = Record<string, unknown>

export async function accessOf(db: Firestore, actor: Actor, doc: Doc) {
  const permissions = (doc.permissions ?? {}) as { crmReadRoles?: string[]; ownOnlyRoles?: string[] }
  const { role, isAdmin } = actor
  const security = securitySettings(doc.security)
  const crmReader = isAdmin || (permissions.crmReadRoles ?? ['admin', 'manager', 'executive', 'accounts']).includes(role)
  const ownOnly = !isAdmin && (permissions.ownOnlyRoles ?? ['executive']).includes(role)
  const teamOnly = !isAdmin && !ownOnly && security.teamOnlyRoles.includes(role)
  const finance = isAdmin || (await loadFinanceRoles(db)).includes(role)
  const staffP4 = crmReader || role === 'accounts'
  const paymentScope: 'all' | 'own' | 'none' = finance || ['accounts', 'manager'].includes(role) ? 'all' : staffP4 ? 'own' : 'none'
  const receiptScope: 'all' | 'own' | 'none' = finance || (staffP4 && !ownOnly) ? 'all' : staffP4 ? 'own' : 'none'
  return { security, crmReader, ownOnly, teamOnly, finance, staffP4, paymentScope, receiptScope, masked: !isAdmin && security.maskedRoles.includes(role) }
}
