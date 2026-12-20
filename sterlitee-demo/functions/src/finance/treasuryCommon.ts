// Shared by the treasury callables (loans, cash items, bank import, commissions).
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { mayFinance, type FinanceRoleKey, type FinanceSettings } from '../crm/financeSettingsLib'
import { requireActor, type Actor } from '../hr/auth'
import { loadFinance } from './financeAccess'

export type Row = Record<string, unknown>

export async function requireFinance(request: CallableRequest<unknown>, key: FinanceRoleKey): Promise<{ db: Firestore; actor: Actor; settings: FinanceSettings }> {
  const db = getFirestore()
  const actor = await requireActor(db, request)
  const settings = await loadFinance(db)
  if (!mayFinance(actor.role, key, settings)) throw new HttpsError('permission-denied', 'Not permitted')
  return { db, actor, settings }
}

export const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

export function docId(value: unknown, label: string): string {
  const id = str(value, 201)
  if (!id || id.length > 200 || id.includes('/') || id === '.' || id === '..' || /^__.*__$/.test(id)) throw new HttpsError('invalid-argument', `${label} is required`)
  return id
}

export function paise(value: unknown, label: string, opts: { min?: number } = {}): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (opts.min ?? 1)) throw new HttpsError('invalid-argument', `${label} must be whole paise${(opts.min ?? 1) > 0 ? ', more than 0' : ''}`)
  return value
}

export function isoDate(value: unknown, label: string): string {
  const v = typeof value === 'string' ? value.trim() : ''
  const ms = Date.parse(`${v}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== v) throw new HttpsError('invalid-argument', `${label} must be a valid date`)
  return v
}
