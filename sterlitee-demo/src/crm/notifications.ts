import { useEffect, useState } from 'react'
import { collection, doc, limit, onSnapshot, orderBy, query, updateDoc, where } from 'firebase/firestore'
import { db } from '../firebase'

export type AppNotification = { id: string; kind: string; leadId: string; title: string; at: string; read: boolean }

export const unreadCount = (items: AppNotification[]) => items.filter(item => !item.read).length

// A lead notification opens the lead; one without a lead opens Tasks.
export const notificationHash = (item: AppNotification) => (item.leadId ? '#/leads/' + encodeURIComponent(item.leadId) : '#/tasks')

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
