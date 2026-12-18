import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ doc: vi.fn(), onSnapshot: vi.fn() }))
vi.mock('../firebase', () => ({ db: {} }))

const { usableSummary, updatedLabel } = await import('./dashboardSummary')

const NOW = Date.parse('2026-12-18T10:00:00.000Z')
const body = (extra: Record<string, unknown> = {}) => ({ doc: { kpis: [{ id: 'k', label: 'K', value: '1', note: '' }], stageCounts: [], updatedAt: '2026-12-18T09:00:00.000Z', reconciledAt: '', ...extra } })

describe('dashboard summary (#11)', () => {
  it('uses a fresh summary', () => {
    expect(usableSummary(body(), NOW)?.kpis).toHaveLength(1)
  })

  it('ignores a missing, malformed or 24h-old summary so the page computes live', () => {
    expect(usableSummary(undefined, NOW)).toBeNull()
    expect(usableSummary({ doc: { kpis: 'x' } }, NOW)).toBeNull()
    expect(usableSummary(body({ updatedAt: '2026-12-17T09:00:00.000Z' }), NOW)).toBeNull()
  })

  it('a recent nightly reconcile keeps an unchanged summary usable', () => {
    expect(usableSummary(body({ updatedAt: '2026-12-10T09:00:00.000Z', reconciledAt: '2026-12-18T02:30:00.000Z' }), NOW)).not.toBeNull()
  })

  it('shows the update time in IST', () => {
    expect(updatedLabel(usableSummary(body(), NOW)!)).toBe('Updated 14:30')
  })
})
