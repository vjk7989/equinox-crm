import { describe, expect, it } from 'vitest'
import { syncLabel } from './Tasks'

describe('RR-E5 calendar sync chip', () => {
  it('Done and Cancelled items show nothing, even when pending', () => {
    expect(syncLabel('Done', 'pending')).toBeNull()
    expect(syncLabel('Done', '')).toBeNull()
    expect(syncLabel('Cancelled', 'pending')).toBeNull()
  })
  it('a calendar that was never connected shows nothing', () => expect(syncLabel('Open', '')).toBeNull())
  it('open items show Synced or Pending', () => {
    expect(syncLabel('Open', 'synced')).toBe('Synced')
    expect(syncLabel('Open', 'pending')).toBe('Pending')
  })
  it('an error shows nothing (the banner covers it)', () => expect(syncLabel('Open', 'error')).toBeNull())
})
