import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'

// The built-in option lists come from listsLib so the client, rules tests and functions share one definition; admins add or rename items in CRM settings.
const ids = (items: readonly { id: string }[]): readonly string[] => items.map(item => item.id)
export const SOURCES = ids(DEFAULT_LISTS.sources)
export const TEMPERATURES = ids(DEFAULT_LISTS.temperatures)
export const CONFIGS = ids(DEFAULT_LISTS.configs)
export const LEAD_STATUS = ['New','Contacted','Site Visit Scheduled','Site Visit Done','Negotiation','Booked','Lost'] as const
export const PROJECTS = ids(DEFAULT_LISTS.projects)

export interface Lead { firstSource?: string; firstSourceAt?: string; medium?: string; campaign?: string; adName?: string; term?: string; landingPage?: string; referrer?: string; id: string; name: string; phone: string; email: string; source: string; budget: number; config: string; project: string; status: string; exec: string; city: string; created: string; partner?: string; temperature?: string; altPhone?: string; followUpDate?: string; revisitDate?: string; calledBy?: string; visitHandledBy?: string; cpName?: string; cpPhone?: string; execEmail?: string; budgetRange?: string; needsVerification?: number; lossReason?: string; lossCompetitor?: string; lostAt?: string; lossFrom?: string; lastContactAt?: string }
export type RateOverride = { basis: 'sqft' | 'fixed'; value: number }
// Server-written (ms timestamps); the client only reads these.
export type UnitBlock = { by: string; byName: string; at: number; until: number; extensions: number; leadId?: string }
export type UnitRestriction = { typeId: string; reason: string; by: string; at: number }
export interface Unit { id: string; project: string; tower: string; floor: number; unitNo: string; config: string; carpet: number; sba: number; facing: string; price: number; rate: number; status: string; rera: string; soldBy?: string; plotArea: number; buaOverride: number; dimension?: string; plc?: string; plot1?: string; plot2?: string; note?: string; leadId?: string; dealId?: string; villaTypeId?: string; agreementStatus?: string; registrationStatus?: string; constructionStatus?: string; baseRateOverride?: RateOverride; constructionRateOverride?: RateOverride; premiumIds?: string[]; chargeIds?: string[]; pricingReason?: string; block?: UnitBlock; restriction?: UnitRestriction; ownerParty?: string; ownerSharePct?: number }
export const UNIT_STATUS = ids(DEFAULT_LISTS.unitStatuses)
export const DEAL_STAGES = ids(DEFAULT_LISTS.dealStages)
export interface Deal { id: string; unit: string; unitId: string; customer: string; phone?: string; email?: string; value: number; exec: string; stage: string; project: string; created: string; discountRequested?: number; approvedDiscount?: number; discountApprovedBy?: string; discountApprovalId?: string }
export const VISIT_STATUS = ids(DEFAULT_LISTS.visitStatuses)
export interface Visit { id: string; when: string; lead: string; project: string; exec: string; status: string; feedback: string; leadId?: string; end?: string; calSync?: string }
export interface Partner { id: string; firm: string; contact: string; rera: string; city: string; leads: number; bookings: number; commission: number }
export const PAYMENT_STATUS = ['Paid','Due','Overdue','Partial','Cancelled'] as const
export const PAYMENT_MODES = ids(DEFAULT_LISTS.paymentModes)
export const MILESTONES = ids(DEFAULT_LISTS.milestones)
export interface Payment { id: string; booking: string; customer: string; milestone: string; due: string; amount: number; paid: number; status: string; mode: string; bookingId?: string; kind?: string; chargeType?: string; track?: string; rowKey?: string; dealId?: string }
export const TASK_KINDS = ['call','meeting','task'] as const
export const TASK_STATUS = ['Open','Done','Cancelled'] as const
export interface Task { id: string; title: string; kind: string; leadId?: string; lead?: string; exec: string; start: string; end?: string; status: string; notes?: string; calSync?: string; teamEmails?: string[]; priority?: string; departmentId?: string; projectId?: string; archived?: number; approvalRequired?: number; dependsOn?: string[]; approvalId?: string; closedBy?: string; recurrenceId?: string; workflowRunId?: string; workflowStep?: number; closePending?: number; visibleTo?: string[] }
