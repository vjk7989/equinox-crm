import { labelOf, type ConfigItem, type Lists } from '../../functions/src/crm/listsLib'
import type { LeadStatus } from './leadStatuses'

// The admin's two lists behind the loss reason dialog (Settings > Lists); the ids are the seeded ones.
export const LOSS_REASONS_LIST = 'c-lossreasons'
export const COMPETITORS_LIST = 'c-competitors'

export type LossChoice = { reason: string; competitor: string }

const activeItems = (lists: Lists, id: string): ConfigItem[] => (lists.custom[id]?.items ?? []).filter(item => item.active)
export const lossReasonOptions = (lists: Lists) => activeItems(lists, LOSS_REASONS_LIST)
export const competitorOptions = (lists: Lists) => activeItems(lists, COMPETITORS_LIST)

// A status asks for a reason only while the admin has at least one reason to pick from.
export const asksLossReason = (status: LeadStatus | undefined, lists: Lists): boolean => status?.needsLossReason === true && lossReasonOptions(lists).length > 0

export function validateLoss(choice: LossChoice, lists: Lists): string {
  if (!lossReasonOptions(lists).some(item => item.id === choice.reason)) return 'Pick a loss reason'
  if (choice.competitor && !competitorOptions(lists).some(item => item.id === choice.competitor)) return 'Pick a competitor from the list'
  return ''
}

// Lead fields written with the status change; leaving a loss status clears them so reports only count leads that are still lost.
export function lossPatch(choice: LossChoice | null, hadLoss: boolean, now: string, fromStatus = ''): Record<string, string> {
  if (choice) return { lossReason: choice.reason, lossCompetitor: choice.competitor, lostAt: now, lossFrom: fromStatus }
  return hadLoss ? { lossReason: '', lossCompetitor: '', lostAt: '', lossFrom: '' } : {}
}

export function lossNote(note: string, choice: LossChoice, lists: Lists): string {
  const competitor = choice.competitor ? `, competitor: ${labelOf(lists.custom[COMPETITORS_LIST]?.items ?? [], choice.competitor)}` : ''
  const line = `Lost: ${labelOf(lists.custom[LOSS_REASONS_LIST]?.items ?? [], choice.reason)}${competitor}`
  return note.trim() ? `${line}. ${note.trim()}` : line
}
