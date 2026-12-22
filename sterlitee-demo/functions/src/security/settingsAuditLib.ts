// What changed in a settings document, with secrets removed. Pure.
import { isDeepStrictEqual } from 'node:util'

export const AUDITED_DOCS = ['crm_settings', 'access', 'rates', 'lead_settings', 'templates', 'hr_settings']
export const MAX_ROWS = 100
export const MAX_VALUE_BYTES = 2048

export type AuditChange = { path: string; before: string | null; after: string | null }

const SECRET_KEY = /pass(word|wd|code)|^pass$|pwd|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|(webhook|auth|signing|encryption)[-_]?key|bearer|jwt|credential|authorization|^otp|otp$/i
// Names that are secret only as a link parameter.
const SECRET_PARAM = /^(key|sig|signature)$/i
// Shorter secret values are not hunted elsewhere, so ordinary text is not mangled.
const MIN_SECRET = 6
const REDACTED = '[redacted]'

type Row = Record<string, unknown>
const isMap = (value: unknown): value is Row => typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype

// A secret-named key, or the `value` of a { name | key, value } pair with a secret name.
const isSecret = (key: string, ...maps: Row[]) => SECRET_KEY.test(key) || (key === 'value' && maps.some(map => [map.name, map.key].some(name => typeof name === 'string' && SECRET_KEY.test(name))))

const collect = (value: unknown, secret: boolean, found: Set<string>): void => {
  if (Array.isArray(value)) value.forEach(item => collect(item, secret, found))
  else if (isMap(value)) Object.entries(value).forEach(([key, item]) => collect(item, secret || isSecret(key, value), found))
  else if (secret && (typeof value === 'string' || typeof value === 'number') && String(value).length >= MIN_SECRET) found.add(String(value))
}

// Secrets written inside a string: link parameters and user info, JSON-style pairs, bearer headers.
const cleanText = (text: string) => text
  .replace(/([?&#])([^=&#?\s"']+)=([^&#\s"']+)/g, (all, mark, name) => (SECRET_KEY.test(name) || SECRET_PARAM.test(name) ? `${mark}${name}=${REDACTED}` : all))
  .replace(/"([^"\\]*)"(\s*:\s*)("(?:[^"\\]|\\.)*"|[^\s,{}[\]"]+)/g, (all, name, colon) => (SECRET_KEY.test(name) ? `"${name}"${colon}"${REDACTED}"` : all))
  .replace(/\/\/[^/\s"'?#]+@/g, `//${REDACTED}@`)
  .replace(/\b(bearer)\s+[\w.~+/=-]+/gi, `$1 ${REDACTED}`)

// `secrets` are values held under secret keys, longest first, removed wherever else they turn up.
const redact = (value: unknown, secrets: string[]): unknown => {
  if (typeof value === 'string') return cleanText(secrets.reduce((text, secret) => text.split(secret).join(REDACTED), value))
  if (typeof value === 'number') return secrets.includes(String(value)) ? REDACTED : value
  if (Array.isArray(value)) return value.map(item => redact(item, secrets))
  if (isMap(value)) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, isSecret(key, value) ? REDACTED : redact(item, secrets)]))
  return value
}

// Lists of rows with an id (or else an email) are compared row by row, so editing one entry does not log the whole list.
const rowKey = (item: unknown) => (isMap(item) ? [item.id, item.email].find((key): key is string => typeof key === 'string' && key !== '') : undefined)
const byId = (value: unknown): { keys: string[]; rows: Row } | null => {
  if (!Array.isArray(value)) return null
  const keys = value.map(rowKey)
  if (keys.includes(undefined) || new Set(keys).size !== keys.length) return null
  return { keys: keys as string[], rows: Object.fromEntries(value.map((item, index) => [keys[index] as string, item])) }
}

// Every save stamps a new top-level updatedAt, which is not a change.
const settingsOf = (value: unknown): Row => {
  if (!isMap(value)) return {}
  const { updatedAt: _, ...rest } = value
  return rest
}

export function settingsChanges(before: unknown, after: unknown): AuditChange[] {
  const found = new Set<string>()
  collect(before, false, found)
  collect(after, false, found)
  const secrets = [...found].sort((a, b) => b.length - a.length)
  const stored = (value: unknown, secret: boolean): string | null => {
    if (value === undefined) return null
    const bytes = Buffer.from(JSON.stringify(secret ? REDACTED : redact(value, secrets)))
    return bytes.length <= MAX_VALUE_BYTES ? bytes.toString() : bytes.subarray(0, MAX_VALUE_BYTES).toString().replace(/\uFFFD+$/, '')
  }
  const changes: AuditChange[] = []
  const add = (path: string, was: unknown, now: unknown, secret: boolean) => changes.push({ path: path.slice(0, 500), before: stored(was, secret), after: stored(now, secret) })
  // Row ids are not key names, so only real map keys are tested for secrecy.
  const walkMap = (was: Row, now: Row, path: (key: string) => string, secret: boolean, rows = false) => {
    for (const key of [...new Set([...Object.keys(was), ...Object.keys(now)])].sort()) walk(was[key], now[key], path(key), secret || (!rows && isSecret(key, was, now)))
  }
  const walk = (was: unknown, now: unknown, path: string, secret: boolean) => {
    if (isDeepStrictEqual(was, now)) return
    if (isMap(was) && isMap(now)) return walkMap(was, now, key => `${path}.${key}`, secret)
    const wasRows = byId(was)
    const nowRows = byId(now)
    if (wasRows && nowRows) {
      const count = changes.length
      walkMap(wasRows.rows, nowRows.rows, key => `${path}[${key}]`, secret, true)
      // Same rows in a new order: log the order only.
      if (changes.length === count) add(path, wasRows.keys, nowRows.keys, secret)
      return
    }
    add(path, was, now, secret)
  }
  walkMap(settingsOf(before), settingsOf(after), key => key, false)
  return changes
}
