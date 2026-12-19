import { useEffect, useState } from 'react'
import { collection, doc, limit, onSnapshot, orderBy, query, updateDoc, where } from 'firebase/firestore'
import { db } from '../firebase'

export type AppNotification = { id: string; kind: string; leadId: string; title: string; at: string; read: boolean }

export const unreadCount = (items: AppNotification[]) => items.filter(item => !item.read).length

// A questionnaire notification opens its Settings section, an approval one opens Approvals, a lead notification opens the lead, anything else opens Tasks.
const APPROVAL_KINDS = ['approval_pending', 'approval_decided']
export const notificationHash = (item: AppNotification) => (item.kind === 'questionnaire_submitted' ? '#/settings/crm/questionnaire' : APPROVAL_KINDS.includes(item.kind) ? '#/approvals' : item.leadId ? '#/leads/' + encodeURIComponent(item.leadId) : '#/tasks')

// Short label shown beside the time; only kinds that need explaining have one.
const LABELS: Record<string, string> = { questionnaire_submitted: 'Questionnaire submitted', approval_pending: 'Approval needed', approval_decided: 'Approval decided' }
export const notificationLabel = (item: AppNotification) => (Object.prototype.hasOwnProperty.call(LABELS, item.kind) ? LABELS[item.kind] : '')

export function parseNotification(id: string, data: Record<string, unknown>): AppNotification {
  return { id, kind: String(data.kind ?? ''), leadId: String(data.leadId ?? ''), title: String(data.title ?? ''), at: String(data.at ?? ''), read: data.read === true }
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
