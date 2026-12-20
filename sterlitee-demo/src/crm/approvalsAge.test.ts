import { describe, expect, it, vi } from 'vitest'
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), where: vi.fn(), query: vi.fn(), onSnapshot: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {} }))
const { ageText } = await import('./approvalsClient')

describe('ageText', () => {
  it('words minutes, hours and days; blank when unknown', () => {
    expect(ageText(0, 1000)).toBe('')
    expect(ageText(1000, 1000 + 5 * 60_000)).toBe('5 min ago')
    expect(ageText(0 + 1, 1 + 3 * 3_600_000)).toBe('3 h ago')
    expect(ageText(1, 1 + 2 * 86_400_000)).toBe('2 d ago')
    expect(ageText(5000, 1000)).toBe('0 min ago')
  })
})
