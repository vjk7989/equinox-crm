// A page with unsaved work registers a guard; the hash router asks it before accepting a navigation.
// The guard returns true when leaving is fine. Otherwise it returns false, shows its own prompt, and calls `proceed` if the user confirms.
export type LeaveGuard = (proceed: () => void) => boolean

let current: LeaveGuard | null = null

export function registerLeaveGuard(guard: LeaveGuard): () => void {
  current = guard
  return () => { if (current === guard) current = null }
}

export const leaveGuardAllows = (proceed: () => void): boolean => (current ? current(proceed) : true)
