import '../options'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { budgetDocId } from '../crm/budgetLib'
import { resolveTags } from '../crm/entityLib'
import type { BudgetPeriod } from '../crm/financeSettingsLib'
import { toPaise } from '../crm/moneyLib'
import { loadFinanceContext, requireFinance } from './financeAccess'

type Row = Record<string, unknown>
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

// '2026-27' year, '2026-27-Q3' quarter, '2026-12' month; a year key must end with the next year.
export function validPeriodKey(key: string, period: BudgetPeriod): boolean {
  if (period === 'month') return /^\d{4}-(0[1-9]|1[0-2])$/.test(key)
  const match = /^(\d{4})-(\d{2})(-Q([1-4]))?$/.exec(key)
  if (!match || Number(match[2]) !== (Number(match[1]) + 1) % 100) return false
  return period === 'quarter' ? match[4] !== undefined : match[3] === undefined
}

// One document per company, project, department, head and period. A change appends to revisions[]; nothing is deleted.
export const budgetSet = onCall(async request => {
  const db = getFirestore()
  const { actor, finance } = await requireFinance(db, request, 'setBudget')
  const ctx = await loadFinanceContext(db)
  const data = (request.data ?? {}) as Row
  const tagged = resolveTags(ctx, { projectId: data.projectId, entityId: data.entityId })
  if (!tagged.ok) throw new HttpsError('invalid-argument', tagged.error)
  const departmentId = text(data.departmentId, 80)
  const headId = text(data.headId, 80)
  if (!ctx.lists.departments.some(item => item.id === departmentId && item.active)) throw new HttpsError('invalid-argument', 'Choose an active department')
  if (!ctx.lists.expenseHeads.some(item => item.id === headId && item.active)) throw new HttpsError('invalid-argument', 'Choose an active expense head')
  const periodKey = text(data.periodKey, 20)
  if (!validPeriodKey(periodKey, finance.budget.period)) throw new HttpsError('invalid-argument', `Period must be a budget ${finance.budget.period}`)
  let amountPaise: number
  try { amountPaise = toPaise(data.amount as string | number) } catch { throw new HttpsError('invalid-argument', 'Amount is not valid') }
  if (amountPaise < 0) throw new HttpsError('invalid-argument', 'A budget cannot be negative')
  const key = { ...tagged.tags, departmentId, headId }
  const id = budgetDocId(key, periodKey)
  const ref = db.doc(`crm_budgets/${id}`)
  const at = new Date().toISOString()
  await db.runTransaction(async tx => {
    const existing = await tx.get(ref)
    const before = existing.exists ? Number(existing.data()?.amountPaise) || 0 : null
    const revision = { at, by: actor.email, fromPaise: before, toPaise: amountPaise, ...(text(data.reason, 300) ? { reason: text(data.reason, 300) } : {}) }
    if (!existing.exists) tx.set(ref, { entityId: key.entityId, projectId: key.projectId, departmentId, headId, periodKey, amountPaise, revisions: [revision], archived: false, createdBy: actor.email, created: FieldValue.serverTimestamp() })
    else tx.update(ref, { amountPaise, revisions: [...((existing.data()?.revisions as unknown[]) ?? []), revision], updatedBy: actor.email, updated: FieldValue.serverTimestamp() })
  })
  return { id, amountPaise }
})
