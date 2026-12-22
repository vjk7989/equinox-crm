// Export decisions and the watermark line. Pure.
import { HttpsError } from 'firebase-functions/v2/https'
import type { SecuritySettings } from './securitySettingsLib'

export const HOUR_MS = 3_600_000
const IST_MS = 5.5 * HOUR_MS
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function parseExport(data: unknown): { dataset: string; rows: number } {
  const { dataset, rows } = (data ?? {}) as { dataset?: unknown; rows?: unknown }
  if (typeof dataset !== 'string' || !/^[\w-]{1,40}$/.test(dataset)) throw new HttpsError('invalid-argument', 'Unknown dataset')
  if (typeof rows !== 'number' || !Number.isInteger(rows) || rows < 0 || rows > 10_000_000) throw new HttpsError('invalid-argument', 'Row count is required')
  return { dataset, rows }
}

export const roleMayExport = (settings: SecuritySettings, dataset: string, actor: { isAdmin: boolean; role: string }): boolean =>
  // The GRE register holds visitor phones: admin only, whatever is stored.
  actor.isAdmin || (dataset !== 'gre-register' && (!Object.hasOwn(settings.exportRoles, dataset) || settings.exportRoles[dataset].includes(actor.role)))

export function watermark(name: string, email: string, now: Date): string {
  const ist = new Date(now.getTime() + IST_MS)
  const two = (value: number) => String(value).padStart(2, '0')
  const clean = name.replace(/[\u0000-\u001F\u007F\u0085\u2028\u2029]+/g, ' ').trim().slice(0, 100) || email
  return `Exported by ${clean} (${email}) on ${two(ist.getUTCDate())} ${MONTHS[ist.getUTCMonth()]} ${ist.getUTCFullYear()}, ${two(ist.getUTCHours())}:${two(ist.getUTCMinutes())} IST`
}
