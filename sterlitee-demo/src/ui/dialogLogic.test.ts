import { describe, expect, it } from 'vitest'
import { backdropAction, trapTarget } from './dialogLogic'

describe('trapTarget', () => {
  it('wraps Tab from the last item to the first', () => expect(trapTarget(3, 2, false)).toBe(0))
  it('wraps Shift+Tab from the first item to the last', () => expect(trapTarget(3, 0, true)).toBe(2))
  it('lets the browser move inside the dialog', () => { expect(trapTarget(3, 1, false)).toBeNull(); expect(trapTarget(3, 1, true)).toBeNull() })
  it('pulls focus in when it is outside', () => { expect(trapTarget(3, -1, false)).toBe(0); expect(trapTarget(3, -1, true)).toBe(2) })
  it('does nothing without focusable items', () => expect(trapTarget(0, -1, false)).toBeNull())
})

describe('backdropAction', () => {
  it('closes an untouched form', () => expect(backdropAction(false)).toBe('close'))
  it('asks before closing a changed form', () => expect(backdropAction(true)).toBe('ask'))
})
