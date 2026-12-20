// Service requests (SLA) and design-change state machine. Pure; no Firestore.
export interface ServiceCategory { id?: string; name?: string; slaHours: number; kind?: 'complaint' | 'defect'; escalateTo?: string }
export interface ServiceStatus { name: string; closed?: boolean }
export interface ServiceRequestLike { targetAt?: string; status: string; escalatedAt?: string | null }

const HOUR_MS = 3_600_000

// Target time = created + category slaHours. Throws on an unusable SLA so a request never gets no deadline.
export function computeTargetAt(createdAt: Date | string, category: Pick<ServiceCategory, 'slaHours'>): string {
  if (createdAt == null || typeof createdAt === 'boolean') throw new Error('Invalid created time')
  const start = new Date(createdAt).getTime()
  const hours = Number(category.slaHours)
  if (!Number.isFinite(start)) throw new Error('Invalid created time')
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('Category has no valid slaHours')
  return new Date(start + hours * HOUR_MS).toISOString()
}

export const isClosed = (status: string, statuses: ServiceStatus[]): boolean =>
  statuses.some(s => s.name === status && s.closed === true)

// True at most once: past target, not closed, not already escalated.
export function shouldEscalate(req: ServiceRequestLike, statuses: ServiceStatus[], now: Date = new Date()): boolean {
  if (req.escalatedAt) return false
  if (isClosed(req.status, statuses)) return false
  if (!req.targetAt) return false
  const target = new Date(req.targetAt).getTime()
  return Number.isFinite(target) && now.getTime() > target
}

export type DesignChangeStatus = 'requested' | 'quoted' | 'buyer-approved' | 'rejected' | 'demanded'
export const DESIGN_CHANGE_TRANSITIONS: Record<DesignChangeStatus, DesignChangeStatus[]> = {
  requested: ['quoted'],
  quoted: ['buyer-approved', 'rejected'],
  'buyer-approved': ['demanded'],
  rejected: [],
  demanded: [],
}

export const canTransitionDesignChange = (from: string, to: string): boolean =>
  Object.prototype.hasOwnProperty.call(DESIGN_CHANGE_TRANSITIONS, from) &&
  DESIGN_CHANGE_TRANSITIONS[from as DesignChangeStatus].includes(to as DesignChangeStatus)

// Returns the new status or throws for an illegal move.
export function transitionDesignChange(from: string, to: string): DesignChangeStatus {
  if (!canTransitionDesignChange(from, to)) throw new Error(`Illegal design-change move: ${from} -> ${to}`)
  return to as DesignChangeStatus
}
