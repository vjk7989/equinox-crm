// Document numbering: format validation, rendering and the transactional counter. Pure; the Firestore binding is in ../numbering.ts.
import { fyOf, istDate } from './moneyLib'

export type NumberReset = 'fy' | 'never'
export type SeriesNumbering = { format: string; reset: NumberReset }
export type NumberingEntity = { id: string; name?: string; code?: string; numbering?: Record<string, Partial<SeriesNumbering>> }

// Minimal transaction surface (a Firestore Transaction satisfies it); the ref is opaque here.
export type CounterRef = unknown
export type CounterTx = { get(ref: CounterRef): Promise<{ exists: boolean; data(): Record<string, unknown> | undefined }>; set(ref: CounterRef, data: Record<string, unknown>): unknown }

const TOKEN = /\{([^{}]*)\}/g
const SIMPLE = new Set(['ENTITY', 'PROJECT', 'FY', 'YYYY', 'MM'])

export function validateFormat(format: unknown, reset?: NumberReset): { ok: true } | { ok: false; error: string } {
  if (typeof format !== 'string' || !format.trim()) return { ok: false, error: 'Format is empty' }
  if (format.length > 80) return { ok: false, error: 'Format is too long' }
  const stripped = format.replace(TOKEN, '')
  if (/[{}]/.test(stripped)) return { ok: false, error: 'Unbalanced braces' }
  let seq = 0
  for (const match of format.matchAll(TOKEN)) {
    const token = match[1]
    if (SIMPLE.has(token)) continue
    const seqMatch = /^SEQ(?::(\d{1,2}))?$/.exec(token)
    if (seqMatch && (!seqMatch[1] || (Number(seqMatch[1]) >= 1 && Number(seqMatch[1]) <= 10))) { seq++; continue }
    return { ok: false, error: `Unknown token {${token}}` }
  }
  if (seq !== 1) return { ok: false, error: '{SEQ} is required exactly once' }
  if (reset === 'fy' && !format.includes('{FY}')) return { ok: false, error: '{FY} is required when the counter resets each financial year' }
  return { ok: true }
}

export function defaultFormat(series: string): string { return `{ENTITY}/${series.toUpperCase()}/{FY}/{SEQ:4}` }

export function entityCode(entity: NumberingEntity): string {
  const given = String(entity.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '')
  if (given) return given
  const initials = String(entity.name ?? '').split(/[^A-Za-z0-9]+/).filter(Boolean).map(word => word[0]).join('').toUpperCase()
  return initials || String(entity.id).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'ENT'
}

export function seriesConfig(entity: NumberingEntity, series: string): SeriesNumbering {
  const configured = entity.numbering?.[series]
  const reset: NumberReset = configured?.reset === 'never' ? 'never' : 'fy'
  const format = validateFormat(configured?.format, reset).ok ? String(configured?.format) : defaultFormat(series)
  return { format, reset }
}

export function renderNumber(format: string, parts: { entity: string; project?: string; at: Date | number | string; seq: number }): string {
  const check = validateFormat(format)
  if (!check.ok) throw new Error(check.error)
  const day = istDate(parts.at)
  return format.replace(TOKEN, (_all, token: string) => {
    if (token === 'ENTITY') return parts.entity
    if (token === 'PROJECT') return parts.project ?? ''
    if (token === 'FY') return fyOf(day)
    if (token === 'YYYY') return day.slice(0, 4)
    if (token === 'MM') return day.slice(5, 7)
    const width = Number(token.split(':')[1] ?? 1)
    return String(parts.seq).padStart(width, '0')
  })
}

export function counterId(entityId: string, series: string, at: Date | number | string, reset: NumberReset): string {
  const part = (value: string) => encodeURIComponent(value).replace(/_/g, '%5F')
  return [entityId, series, reset === 'never' ? 'all' : fyOf(at)].map(part).join('_')
}

// Reads and bumps the counter inside the caller's transaction. Firestore retries a transaction whose read changed, so two concurrent
// callers can never commit the same number. The caller must do all its reads before any write in the same transaction.
export async function nextNumber(tx: CounterTx, refFor: (id: string) => CounterRef, entity: NumberingEntity, series: string, at: Date | number | string, project?: string): Promise<string> {
  const { format, reset } = seriesConfig(entity, series)
  const ref = refFor(counterId(entity.id, series, at, reset))
  const snap = await tx.get(ref)
  const last = snap.exists ? Number(snap.data()?.seq) || 0 : 0
  const seq = last + 1
  tx.set(ref, { seq, entityId: entity.id, series, fy: reset === 'never' ? 'all' : fyOf(at), updatedAt: new Date().toISOString() })
  return renderNumber(format, { entity: entityCode(entity), project, at, seq })
}
