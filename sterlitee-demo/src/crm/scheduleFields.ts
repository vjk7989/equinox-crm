export type ScheduleField = 'start' | 'minutes' | 'exec' | 'project' | ''

/** Which field a schedule validation message (from buildScheduledRow) belongs to; '' = not tied to one field. */
export function scheduleErrorField(message: string): ScheduleField {
  if (message.startsWith('Choose a date')) return 'start'
  if (message.startsWith('Duration')) return 'minutes'
  if (message.startsWith('Choose who')) return 'exec'
  if (message.startsWith('Choose a project')) return 'project'
  return ''
}
