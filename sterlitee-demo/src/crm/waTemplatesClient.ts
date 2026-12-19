import { useEffect, useState } from 'react'
import { collection, onSnapshot } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { db, functions } from '../firebase'
import { friendlyMetaError } from './metaClient'

// One document per Meta template, id `${name}_${language}`; written only by the waTemplates function.
export type WaTemplateDoc = { name: string; language: string; category: string; status: string; reason: string; syncedAt: number | null; statusAt: number | null }
export type WaTemplateMap = Record<string, WaTemplateDoc>

const call = <TResult,>(data: Record<string, unknown>) => httpsCallable<Record<string, unknown>, TResult>(functions, 'waTemplates')(data).then(result => result.data)

export const syncTemplates = () => call<{ synced: number }>({ action: 'sync' })
export const submitTemplate = (templateId: string) => call<{ docId: string; metaId: string; status: string }>({ action: 'submit', templateId })
export const deleteAtMeta = (name: string) => call<{ deleted: boolean; removed: number }>({ action: 'delete', name })

export function friendlyWaError(error: unknown): string {
  const code = typeof (error as { code?: unknown } | null)?.code === 'string' ? (error as { code: string }).code : ''
  if (code.endsWith('permission-denied')) return 'You do not have permission to manage WhatsApp templates.'
  if (code.endsWith('failed-precondition') && !(error as { message?: unknown }).message) return 'WhatsApp is not set up yet: connect the business account first.'
  return friendlyMetaError(error)
}

export const waTemplateKey = (name: string, language: string) => `${name}_${language}`

// Firestore timestamps, ISO strings and epoch numbers all show up depending on who wrote the field.
export function toMillis(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') { const parsed = Date.parse(value); return Number.isNaN(parsed) ? null : parsed }
  if (value && typeof value === 'object') {
    const stamp = value as { toMillis?: () => number; seconds?: number }
    if (typeof stamp.toMillis === 'function') return stamp.toMillis()
    if (typeof stamp.seconds === 'number') return stamp.seconds * 1000
  }
  return null
}

export function parseWaTemplate(raw: Record<string, unknown>): WaTemplateDoc {
  const text = (value: unknown) => (typeof value === 'string' ? value : '')
  return { name: text(raw.name), language: text(raw.language), category: text(raw.category), status: text(raw.status).toUpperCase(), reason: text(raw.reason), syncedAt: toMillis(raw.syncedAt), statusAt: toMillis(raw.statusAt) }
}

// Live Meta status for every template; stays empty for people the rules do not allow (non-marketing).
export function useWaTemplates(enabled: boolean): WaTemplateMap {
  const [items, setItems] = useState<WaTemplateMap>({})
  useEffect(() => {
    if (!enabled) return undefined
    return onSnapshot(collection(db, 'wa_templates'), snapshot => {
      setItems(Object.fromEntries(snapshot.docs.map(row => [row.id, parseWaTemplate(row.data())])))
    }, () => setItems({}))
  }, [enabled])
  return items
}
