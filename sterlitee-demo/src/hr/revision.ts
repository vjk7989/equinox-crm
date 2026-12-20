export type RevisionPreview = { valid: boolean; diff: number; percent: number }

export function revisionPreview(current: number, next: number): RevisionPreview {
  const valid = Number.isFinite(next) && Number.isFinite(Number(current)) && next > 0 && current > 0
  if (!valid) return { valid: false, diff: 0, percent: 0 }
  return { valid: true, diff: next - current, percent: Math.round(((next - current) / current) * 1000) / 10 }
}

export function isIsoDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00Z')
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function extendDays(text: string): number {
  const days = Number(text)
  return Number.isInteger(days) && days >= 1 && days <= 365 ? days : 0
}
