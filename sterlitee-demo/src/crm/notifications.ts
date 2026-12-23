import { useEffect, useState } from 'react'
import { collection, doc, limit, onSnapshot, orderBy, query, updateDoc, where } from 'firebase/firestore'
import { db } from '../firebase'

export type AppNotification = { id: string; kind: string; leadId: string; title: string; at: string; read: boolean; requestId?: string }

export const unreadCount = (items: AppNotification[]) => items.filter(item => !item.read).length

// A questionnaire notification opens its Settings section, an approval one opens Approvals, a spend alert opens the Alerts tab of the Meta hub, a Meta change the hub, an export alert the security settings, a lead notification opens the lead, anything else opens Tasks.
const APPROVAL_KINDS = ['approval_pending', 'approval_decided']
export const notificationHash = (item: AppNotification) => (item.kind === 'questionnaire_submitted' ? '#/settings/crm/questionnaire' : APPROVAL_KINDS.includes(item.kind) ? '#/approvals' : item.kind === 'meta_spend_alert' ? '#/meta/alerts' : item.kind === 'marketing_alert' ? '#/marketing' : item.kind === 'stock_reorder' ? '#/purchase' : item.kind === 'construction_delay' ? '#/construction' : item.kind === 'legal_reminder' ? '#/legal' : item.kind === 'privacy_check' ? '#/privacy/' + encodeURIComponent(item.requestId ?? '') : item.kind === 'meta_change_applied' ? '#/meta' : item.kind === 'export_alert' ? '#/settings/crm/security' : item.kind === 'partner_expiry' ? '#/partners' : item.leadId ? '#/leads/' + encodeURIComponent(item.leadId) : '#/tasks')

// Short label shown beside the time; only kinds that need explaining have one.
const LABELS: Record<string, string> = { workflow_step: 'Workflow task', workflow_attention: 'Workflow stopped', questionnaire_submitted: 'Questionnaire submitted', approval_pending: 'Approval needed', approval_decided: 'Approval decided', meta_spend_alert: 'Meta spend alert', marketing_alert: 'Marketing alert', meta_change_applied: 'Meta change', export_alert: 'Large export', partner_expiry: 'Partner document expiry', partner_mismatch: 'Channel partner mismatch', partner_added: 'Channel partner added', partner_pending: 'Channel partner waiting', partner_merge: 'Merged lead partner', legal_reminder: 'Legal reminder', privacy_check: 'Erase request', stock_reorder: 'Stock to reorder', construction_delay: 'Construction delay' }
export const notificationLabel = (item: AppNotification) => (Object.prototype.hasOwnProperty.call(LABELS, item.kind) ? LABELS[item.kind] : '')

export function parseNotification(id: string, data: Record<string, unknown>): AppNotification {
  return { id, kind: String(data.kind ?? ''), leadId: String(data.leadId ?? ''), title: String(data.title ?? ''), at: String(data.at ?? ''), read: data.read === true, ...(data.requestId ? { requestId: String(data.requestId) } : {}) }
}

export function useNotifications(email: string): AppNotification[] {
  const [items, setItems] = useState<AppNotification[]>([])
  useEffect(() => {
    const feed = query(collection(db, 'notifications'), where('toEmail', '==', email.toLowerCase()), orderBy('at', 'desc'), limit(30))
    return onSnapshot(feed, snapshot => setItems(snapshot.docs.map(row => parseNotification(row.id, row.data()))), () => setItems([]))
  }, [email])
  return items
}

// The rules allow recipients to change only `read`.
export const markRead = (id: string) => updateDoc(doc(db, 'notifications', id), { read: true })
