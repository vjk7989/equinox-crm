import type { Directory } from '../auth/directory'
import { canView } from '../auth/roles'
import type { HrSettings } from './settings'

export type InterviewInput = { round: string; start: string; minutes: number; interviewerName: string; crmName: string }
export type OfferStatus = 'sent' | 'accepted' | 'declined'
export type OfferState = OfferStatus | 'expired' | 'none'

export const OFFER_STATUSES: OfferStatus[] = ['sent', 'accepted', 'declined']

// Title carries name and (optionally) position only: no phone, email or resume ever reach the task or the calendar.
// Reads "Meeting: Interview with <name> (<position>, <round>)" once the calendar adds its kind prefix.
export function interviewTitle(name: string, position: string, round: string, showPosition: boolean): string {
  const detail = [showPosition ? position.trim() : '', round.trim()].filter(Boolean).join(', ')
  return `Interview with ${name.trim()}${detail ? ` (${detail})` : ''}`.slice(0, 120)
}

export type InterviewCheck = { ok: true; end: string } | { ok: false; error: string }

export function checkInterview(input: InterviewInput, now: number): InterviewCheck {
  const start = Date.parse(input.start)
  if (Number.isNaN(start)) return { ok: false, error: 'Choose a date and time' }
  if (start < now - 60 * 60 * 1000) return { ok: false, error: 'The interview time is in the past' }
  if (!input.round.trim()) return { ok: false, error: 'Name the round (for example "Technical round")' }
  if (!input.crmName.trim()) return { ok: false, error: 'The interviewer needs a CRM user so the interview reaches their calendar' }
  if (!Number.isInteger(input.minutes) || input.minutes < 5 || input.minutes > 480) return { ok: false, error: 'Duration must be 5 to 480 minutes' }
  return { ok: true, end: new Date(start + input.minutes * 60000).toISOString() }
}

export function buildInterviewTask(candidate: { name: string; position: string }, input: InterviewInput, settings: Pick<HrSettings, 'interviews'>, now = Date.now()): Record<string, string | number> | { error: string } {
  const checked = checkInterview(input, now)
  if (!checked.ok) return { error: checked.error }
  return {
    id: 'T-' + now, title: interviewTitle(candidate.name, candidate.position, input.round, settings.interviews.showPosition), kind: 'meeting', leadId: '', lead: '', exec: input.crmName.trim(),
    start: new Date(input.start).toISOString(), end: checked.end, status: 'Open', notes: '', calSync: '',
  }
}

// The row for crm_tasks. It goes to the interviewer by sign-in address, which is what shows it in their Tasks and My Day.
export function interviewTaskWrite({ id, ...fields }: Record<string, string | number>, users: { name: string; email: string }[], by: string) {
  const email = users.find(user => user.name === fields.exec)?.email.toLowerCase()
  // teamEmails lets an interviewer whose role reads no CRM tasks read this one.
  return email ? { docId: String(id), fields: { ...fields, execEmail: email, teamEmails: [email], updatedBy: by.toLowerCase() } } : null
}

// A role with neither page never sees the task, so whoever scheduled it has to say so.
export function interviewSaved(name: string, email: string, { users, roles }: Directory): string {
  const roleId = users.find(user => user.email.toLowerCase() === email)?.roleId
  const role = roles.find(item => item.id === roleId)
  return role && (canView(role, 'tasks') || canView(role, 'my-day')) ? 'Interview scheduled and added to the interviewer\'s calendar' : `Interview saved. ${name} has no task list in the CRM, so please tell them yourself.`
}

// 'sent' turns into 'expired' once the reply date has passed without an answer.
export function offerState(offer: { status?: string; respondBy?: string } | undefined, today: string): OfferState {
  if (!offer?.status) return 'none'
  if (offer.status === 'sent' && offer.respondBy && offer.respondBy < today) return 'expired'
  return (OFFER_STATUSES as string[]).includes(offer.status) ? (offer.status as OfferStatus) : 'none'
}
