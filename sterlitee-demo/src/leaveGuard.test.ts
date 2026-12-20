import { describe, expect, it, vi } from 'vitest'
import { leaveGuardAllows, registerLeaveGuard } from './leaveGuard'

describe('leave guard', () => {
  it('allows leaving when nothing is registered', () => expect(leaveGuardAllows(() => undefined)).toBe(true))
  it('asks the registered guard and passes proceed along', () => {
    const proceed = vi.fn()
    const guard = vi.fn((go: () => void) => { go(); return false })
    const unregister = registerLeaveGuard(guard)
    expect(leaveGuardAllows(proceed)).toBe(false)
    expect(proceed).toHaveBeenCalled()
    unregister()
    expect(leaveGuardAllows(() => undefined)).toBe(true)
  })
  it('an old unregister does not remove a newer guard', () => {
    const first = registerLeaveGuard(() => false)
    const second = registerLeaveGuard(() => false)
    first()
    expect(leaveGuardAllows(() => undefined)).toBe(false)
    second()
  })
})
