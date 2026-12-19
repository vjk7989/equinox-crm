// Pure helpers for the public site (formatting and the resume link).
import { OTHER_PREFIX } from '../../functions/src/qLib'
export const formatInr = (value: number): string => {
  const text = Math.abs(value).toFixed(2).replace(/\.00$/, '')
  const [whole, fraction] = text.split('.')
  const last3 = whole.slice(-3)
  const rest = whole.slice(0, -3)
  const grouped = rest ? rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + last3 : last3
  return (value < 0 && text !== '0' ? '-' : '') + grouped + (fraction ? '.' + fraction : '')
}

// Live text for the money box: keeps digits and one decimal point (max 2 places) and groups the whole part.
export const moneyInputText = (raw: string): string => {
  const cleaned = raw.replace(/[^\d.]/g, '')
  const dot = cleaned.indexOf('.')
  const whole = (dot < 0 ? cleaned : cleaned.slice(0, dot)).replace(/^0+(?=\d)/, '')
  const fraction = dot < 0 ? null : cleaned.slice(dot + 1).replace(/\./g, '').slice(0, 2)
  const grouped = whole.length > 3 ? whole.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + whole.slice(-3) : whole
  return grouped + (fraction === null ? '' : '.' + fraction)
}

export const parseMoney = (text: string): number | null => {
  const cleaned = text.replace(/,/g, '').trim()
  if (!cleaned || cleaned === '.') return null
  const value = Number(cleaned)
  return Number.isFinite(value) && value >= 0 ? value : null
}

export type Resume = { id: string; key: string }

// "?r=<id>&k=<key>" from a copied link; anything else is not a resume link.
export function parseResume(search: string): Resume | null {
  const params = new URLSearchParams(search)
  const id = params.get('r') ?? ''
  const key = params.get('k') ?? ''
  return /^[A-Za-z0-9]{10,40}$/.test(id) && /^[A-Za-z0-9]{20,128}$/.test(key) ? { id, key } : null
}

export const resumeLink = (base: string, id: string, key: string): string => `${base.split('?')[0].split('#')[0]}?r=${encodeURIComponent(id)}&k=${encodeURIComponent(key)}`
export const moduleLink = (base: string, moduleId: string): string => `${base.split('?')[0].split('#')[0]}?m=${encodeURIComponent(moduleId)}`
export const moduleFromSearch = (search: string): string => new URLSearchParams(search).get('m') ?? ''

export const formatBytes = (size: number): string => (size >= 1048576 ? (size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(size / 1024)) + ' KB')

// Tap-to-advance (Typeform style): single, yes/no and scale only, and only when a real new choice is made.
export const autoAdvances = (type: string, before: unknown, after: unknown): boolean => {
  if (type !== 'single' && type !== 'yesno' && type !== 'scale') return false
  if (after === undefined || after === before) return false
  return !(typeof after === 'string' && after.startsWith(OTHER_PREFIX))
}

// One line for a collapsed table row on phones.
export const rowSummary = (index: number, row: string[]): string => {
  const filled = row.map(cell => cell.trim()).filter(Boolean)
  return filled.length ? `Row ${index + 1} · ${filled.slice(0, 3).join(', ')}` : `Row ${index + 1} · empty — tap to fill`
}

// First line is the lead sentence; lines starting with "- " are the bullets.
export const parseIntro = (text: string): { lead: string; bullets: string[] } => {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean)
  return { lead: lines.filter(line => !line.startsWith('- ')).join(' '), bullets: lines.filter(line => line.startsWith('- ')).map(line => line.slice(2)) }
}
