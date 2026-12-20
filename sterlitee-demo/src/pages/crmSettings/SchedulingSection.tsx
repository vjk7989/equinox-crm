import { freshDefaultLists, sanitizeLists, type VisitStatusItem } from '../../../functions/src/crm/listsLib'
import { DEFAULT_SCHEDULING, SCHEDULE_KINDS, sanitizeScheduling, type ScheduleKindId } from '../../../functions/src/crm/schedulingLib'
import { listErrors } from './ListEditor'
import { VisitStatusEditor } from './ListSections'
import { SectionFrame, useDraft, type SectionProps } from './section'

type Draft = { statuses: VisitStatusItem[]; kinds: Record<ScheduleKindId, { label: string; defaultMinutes: string; fallbackMinutes: string; reminders: string }>; min: string; max: string }

const toText = (value: number[]) => value.join(', ')
const draftOf = (props: SectionProps): Draft => {
  const { scheduling, lists } = props.settings
  return {
    statuses: lists.visitStatuses,
    kinds: Object.fromEntries(SCHEDULE_KINDS.map(id => [id, { label: scheduling.kinds[id].label, defaultMinutes: String(scheduling.kinds[id].defaultMinutes), fallbackMinutes: String(scheduling.kinds[id].fallbackMinutes), reminders: toText(scheduling.kinds[id].reminders) }])) as Draft['kinds'],
    min: String(scheduling.minMinutes),
    max: String(scheduling.maxMinutes),
  }
}
const numbers = (text: string): number[] | null => {
  const parts = text.split(',').map(item => item.trim()).filter(Boolean)
  const values = parts.map(Number)
  return values.every(value => Number.isInteger(value) && value >= 0 && value <= 10080) ? values : null
}

const KIND_NAMES: Record<ScheduleKindId, string> = { call: 'Calls', site_visit: 'Site visits', meeting: 'Meetings', task: 'Tasks' }

export function SchedulingSection(props: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(draftOf(props))
  const min = Number(draft.min), max = Number(draft.max)
  const errors = [
    ...listErrors('Visit statuses', draft.statuses),
    ...(!(Number.isInteger(min) && min >= 1 && Number.isInteger(max) && max >= min && max <= 1440) ? ['Shortest and longest duration must be whole minutes, shortest first'] : []),
    ...SCHEDULE_KINDS.flatMap(id => {
      const kind = draft.kinds[id]
      const found: string[] = []
      if (!kind.label.trim()) found.push(`${KIND_NAMES[id]}: name is required`)
      if (![kind.defaultMinutes, kind.fallbackMinutes].every(value => Number.isInteger(Number(value)) && Number(value) >= 1)) found.push(`${KIND_NAMES[id]}: durations must be whole minutes`)
      else if (Number(kind.defaultMinutes) < min || Number(kind.defaultMinutes) > max) found.push(`${KIND_NAMES[id]}: default length must be between ${min} and ${max}`)
      if (!numbers(kind.reminders)) found.push(`${KIND_NAMES[id]}: reminders are whole minutes separated by commas`)
      return found
    }),
  ]
  const set = (id: ScheduleKindId, patch: Partial<Draft['kinds'][ScheduleKindId]>) => setDraft({ ...draft, kinds: { ...draft.kinds, [id]: { ...draft.kinds[id], ...patch } } })
  const save = () => {
    const kinds = Object.fromEntries(SCHEDULE_KINDS.map(id => [id, { label: draft.kinds[id].label, defaultMinutes: Number(draft.kinds[id].defaultMinutes), fallbackMinutes: Number(draft.kinds[id].fallbackMinutes), reminders: numbers(draft.kinds[id].reminders) ?? [] }]))
    props.save(current => ({
      ...current,
      lists: sanitizeLists({ ...current.lists, visitStatuses: draft.statuses }),
      scheduling: sanitizeScheduling({ kinds, minMinutes: min, maxMinutes: max, crmBaseUrl: current.scheduling.crmBaseUrl, followUpWindow: current.scheduling.followUpWindow }),
    }))
    props.notify('Saved')
  }
  const reset = () => setDraft(draftOf({ ...props, settings: { ...props.settings, scheduling: DEFAULT_SCHEDULING, lists: { ...props.settings.lists, visitStatuses: freshDefaultLists().visitStatuses } } }))
  return (
    <SectionFrame title="Site visits & tasks" hint="Visit statuses, and how calls, visits, meetings and tasks look on the calendar." dirty={dirty} errors={errors} onSave={save} onReset={reset}>
      <h3>Visit statuses</h3>
      <VisitStatusEditor statuses={draft.statuses} onChange={statuses => setDraft({ ...draft, statuses })} />
      <h3>Scheduling</h3>
      <div className="cset-grid">
        <label><span>Shortest allowed (minutes)</span><input inputMode="numeric" value={draft.min} onChange={event => setDraft({ ...draft, min: event.target.value })} /></label>
        <label><span>Longest allowed (minutes)</span><input inputMode="numeric" value={draft.max} onChange={event => setDraft({ ...draft, max: event.target.value })} /></label>
      </div>
      {SCHEDULE_KINDS.map(id => (
        <div key={id}>
          <b>{KIND_NAMES[id]}</b>
          <div className="cset-grid">
            <label><span>Name</span><input value={draft.kinds[id].label} maxLength={30} onChange={event => set(id, { label: event.target.value })} /></label>
            <label><span>Default length (minutes)</span><input inputMode="numeric" value={draft.kinds[id].defaultMinutes} onChange={event => set(id, { defaultMinutes: event.target.value })} /></label>
            <label><span>Calendar length when none is set</span><input inputMode="numeric" value={draft.kinds[id].fallbackMinutes} onChange={event => set(id, { fallbackMinutes: event.target.value })} /></label>
            <label><span>Reminders (minutes before)</span><input value={draft.kinds[id].reminders} placeholder="60, 15" onChange={event => set(id, { reminders: event.target.value })} /></label>
          </div>
        </div>
      ))}
    </SectionFrame>
  )
}
