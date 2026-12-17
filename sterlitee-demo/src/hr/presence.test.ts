import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {} }))
vi.mock('firebase/firestore', () => ({ doc: vi.fn(), getDoc: vi.fn(), setDoc: vi.fn(), updateDoc: vi.fn() }))

import { istDate, PING_INTERVAL_MS, shouldPing } from './presence'

const NOW = Date.UTC(2026, 11, 17, 6, 0)
const FIVE = 5 * 60 * 1000

describe('shouldPing (visible + input within 5 min; at most one write per 5 min)', () => {
  it('the interval is 5 minutes', () => {
    expect(PING_INTERVAL_MS).toBe(FIVE)
  })

  it('first ping of a visible, active tab is written', () => {
    expect(shouldPing({ visible: true, lastInputAt: NOW, lastWriteAt: 0 }, NOW)).toBe(true)
  })

  it('a hidden tab never pings', () => {
    expect(shouldPing({ visible: false, lastInputAt: NOW, lastWriteAt: 0 }, NOW)).toBe(false)
  })

  it('input exactly 5 min ago still counts; 5 min + 1 ms does not', () => {
    expect(shouldPing({ visible: true, lastInputAt: NOW - FIVE, lastWriteAt: 0 }, NOW)).toBe(true)
    expect(shouldPing({ visible: true, lastInputAt: NOW - FIVE - 1, lastWriteAt: 0 }, NOW)).toBe(false)
  })

  it('a write 4:59 ago blocks; exactly 5:00 ago allows', () => {
    expect(shouldPing({ visible: true, lastInputAt: NOW, lastWriteAt: NOW - FIVE + 1000 }, NOW)).toBe(false)
    expect(shouldPing({ visible: true, lastInputAt: NOW, lastWriteAt: NOW - FIVE }, NOW)).toBe(true)
  })

  it('a minute-by-minute ticker writes at most once per 5 minutes over half an hour of activity', () => {
    const state = { visible: true, lastInputAt: NOW, lastWriteAt: 0 }
    let writes = 0
    for (let minute = 0; minute < 30; minute += 1) {
      const now = NOW + minute * 60000
      state.lastInputAt = now
      if (shouldPing(state, now)) {
        writes += 1
        state.lastWriteAt = now
      }
    }
    expect(writes).toBe(6)
  })

  it('an idle user stops pinging once input is over 5 minutes old', () => {
    const state = { visible: true, lastInputAt: NOW, lastWriteAt: NOW }
    expect(shouldPing(state, NOW + FIVE)).toBe(true)
    expect(shouldPing(state, NOW + FIVE + 1)).toBe(false)
  })
})

describe('istDate', () => {
  it('18:30 UTC on 31 Dec is 1 Jan in IST; a millisecond before is 31 Dec', () => {
    const midnightIst = Date.UTC(2026, 11, 31, 18, 30)
    expect(istDate(midnightIst)).toBe('2027-01-01')
    expect(istDate(midnightIst - 1)).toBe('2026-12-31')
  })
})
