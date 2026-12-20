import { statusName, type DealStageRules, type LeadStatus } from './leadStatuses'
import type { Template, TemplateTrigger } from './templates'

export const TRIGGER_LOG_LIMIT = 200

export function describeTrigger(trigger: TemplateTrigger): string {
  if (trigger.kind === 'new_lead') return trigger.source ? `New lead from ${trigger.source}` : 'New lead created'
  if (trigger.kind === 'cp_registration') return 'Channel partner lead registered'
  if (trigger.kind === 'missed_call') return 'Missed inbound call'
  if (trigger.kind === 'site_visit') return [trigger.onScheduled ? 'Site visit scheduled' : '', trigger.reminderHours !== null ? `Site visit reminder ${trigger.reminderHours}h before` : ''].filter(Boolean).join(' + ')
  return [trigger.daysBefore !== null ? `Payment due ${trigger.daysBefore === 0 ? 'today' : `${trigger.daysBefore}d before`}` : '', trigger.onOverdue ? 'Payment overdue' : ''].filter(Boolean).join(' + ')
}

// Status and stage mappings come from lead_settings, the single source of truth for them.
export function templateTriggerLabels(template: Template, statuses: LeadStatus[], rules: DealStageRules): string[] {
  const fromStatuses = statuses.filter(status => status.autoTemplateId === template.id).map(status => `Status becomes ${statusName(status, statuses)}`)
  const fromStages = Object.entries(rules).filter(([, rule]) => rule.autoTemplateId === template.id).map(([stage]) => `Stage becomes ${stage}`)
  return [...fromStatuses, ...fromStages, ...(template.triggers ?? []).map(describeTrigger)]
}
