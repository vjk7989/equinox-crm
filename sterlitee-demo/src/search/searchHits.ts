import { recordHash } from '../crm/recordConfig'

export type Hit = { kind: string; id: string; title: string; subtitle: string; phone?: string }

export const KIND_LABELS: Record<string, string> = { lead: 'Lead', deal: 'Deal', task: 'Task', customer: 'Customer', unit: 'Unit', partner: 'Partner' }

// Leads and deals have a page of their own; the others open their list.
export const hitHref = (hit: Hit) =>
  hit.kind === 'lead' ? recordHash('leads', hit.id)
    : hit.kind === 'deal' ? recordHash('deals', hit.id)
      : ({ task: '#/tasks', customer: '#/bookings', unit: '#/inventory', partner: '#/partners' } as Record<string, string>)[hit.kind] ?? '#/dashboard'
