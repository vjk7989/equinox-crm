export const SOURCES = ['Walk-in','IVR','Meta','Google Ads','Channel Partner'] as const
export const TEMPERATURES = ['Hot','Warm','Cold'] as const
export const CONFIGS = ['1BHK','2BHK','3BHK','4BHK','Villa','Plot'] as const
export const LEAD_STATUS = ['New','Contacted','Site Visit Scheduled','Site Visit Done','Negotiation','Booked','Lost'] as const
export const PROJECTS = ['Sterlitee Regal Park','Sterlitee Heights','Sterlitee Greens','Sterlitee Business Bay'] as const

export interface Lead { id: string; name: string; phone: string; email: string; source: string; budget: number; config: string; project: string; status: string; exec: string; city: string; created: string; partner?: string; temperature?: string; altPhone?: string; followUpDate?: string; revisitDate?: string; calledBy?: string; visitHandledBy?: string; cpName?: string; cpPhone?: string }
export interface Unit { id: string; project: string; tower: string; floor: number; unitNo: string; config: string; carpet: number; sba: number; facing: string; price: number; rate: number; status: string; rera: string; soldBy?: string; plotArea: number; buaOverride: number; dimension?: string; plc?: string; plot1?: string; plot2?: string; note?: string; leadId?: string; dealId?: string }
export const UNIT_STATUS = ['Available','Hold','Booked','Sold','Not released'] as const
export const DEAL_STAGES = ['Enquiry','Site Visit','Negotiation','Token Paid','Agreement','Registration','Possession'] as const
export interface Deal { id: string; unit: string; unitId: string; customer: string; phone?: string; email?: string; value: number; exec: string; stage: string; project: string; created: string }
export const VISIT_STATUS = ['Scheduled','Completed','No-show','Rescheduled','Cancelled'] as const
export interface Visit { id: string; when: string; lead: string; project: string; exec: string; status: string; feedback: string; leadId?: string; end?: string; calSync?: string }
export interface Partner { id: string; firm: string; contact: string; rera: string; city: string; leads: number; bookings: number; commission: number }
export const PAYMENT_STATUS = ['Paid','Due','Overdue'] as const
export const PAYMENT_MODES = ['NEFT','RTGS','Cheque','UPI'] as const
export const MILESTONES = ['Booking amount','On agreement','Plinth','Slab 1','Slab 2','Slab 3','Slab 4','Possession']
export interface Payment { id: string; booking: string; customer: string; milestone: string; due: string; amount: number; paid: number; status: string; mode: string }
export const TASK_KINDS = ['call','meeting','task'] as const
export const TASK_STATUS = ['Open','Done','Cancelled'] as const
export interface Task { id: string; title: string; kind: string; leadId?: string; lead?: string; exec: string; start: string; end?: string; status: string; notes?: string; calSync?: string }
