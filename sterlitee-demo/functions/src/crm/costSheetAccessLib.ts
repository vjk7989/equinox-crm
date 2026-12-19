// Who may issue a cost sheet: the roles the admin set for booking or for editing prices (the cost-sheet page shows its
// button to the same people), plus admin. Defaults mirror DEFAULT_PERMISSIONS in src/auth/roles.ts (a test keeps them equal).
export const DEFAULT_BOOKING_ROLES = ['manager']
export const DEFAULT_PRICING_ROLES: string[] = []

const idList = (value: unknown, fallback: string[]): string[] =>
  Array.isArray(value) ? [...new Set(value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map(item => item.trim()))].slice(0, 100) : fallback

export function mayIssueCostSheet(role: string, permissions: unknown): boolean {
  if (role === 'admin') return true
  const rec = (typeof permissions === 'object' && permissions !== null && !Array.isArray(permissions) ? permissions : {}) as Record<string, unknown>
  return [...idList(rec.bookingRoles, DEFAULT_BOOKING_ROLES), ...idList(rec.pricingRoles, DEFAULT_PRICING_ROLES)].includes(role)
}
