// Pure rules behind Dialog, kept apart so they can be unit tested without a DOM.

/** Index to focus after Tab / Shift+Tab inside a trapped dialog; null = let the browser move focus. */
export function trapTarget(count: number, active: number, shift: boolean): number | null {
  if (count <= 0) return null
  if (shift) return active <= 0 ? count - 1 : null
  return active < 0 || active >= count - 1 ? 0 : null
}

/** What a tap on the backdrop does: an untouched form closes, a changed one asks first. */
export function backdropAction(dirty: boolean): 'close' | 'ask' {
  return dirty ? 'ask' : 'close'
}
