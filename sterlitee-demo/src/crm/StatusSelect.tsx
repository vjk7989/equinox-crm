import { Chip } from '../ui'
import { useCrm } from './context'
import { handSelectableStatuses, resolveStatus, statusName, UNKNOWN_STATUS_LABEL } from './leadStatuses'

export function StatusChip({ value }: { value: unknown }) {
  const { statuses } = useCrm()
  const { status } = resolveStatus(value, statuses)
  return <Chip v={status ? status.label : UNKNOWN_STATUS_LABEL} color={status ? status.color : 'gray'} />
}

// handOnly greys out deal-driven statuses ("set by booking") so they show but cannot be picked.
export function StatusOptions({ exclude, handOnly, current }: { exclude?: string; handOnly?: boolean; current?: string }) {
  const { groups } = useCrm()
  return <>{groups.map(group => {
    const pickable = new Set(handSelectableStatuses(group.statuses).map(status => status.id))
    const options = group.statuses.filter(status => status.id !== exclude)
    return options.length ? <optgroup key={group.name} label={group.name}>{options.map(status => { const locked = Boolean(handOnly) && !pickable.has(status.id) && status.id !== current; return <option key={status.id} value={status.id} disabled={locked}>{locked ? `${status.label} (set by booking)` : status.label}</option> })}</optgroup> : null
  })}</>
}

type StatusSelectProps = { value: unknown; onChange: (statusId: string) => void; allLabel?: string; disabled?: boolean; exclude?: string; handOnly?: boolean }

export function StatusSelect({ value, onChange, allLabel, disabled, exclude, handOnly = allLabel === undefined }: StatusSelectProps) {
  const { statuses } = useCrm()
  const resolved = resolveStatus(value, statuses)
  const raw = allLabel !== undefined && value === '' ? '' : resolved.id
  return (
    <select value={raw} disabled={disabled} onChange={event => onChange(event.target.value)}>
      {allLabel !== undefined && <option value="">{allLabel}</option>}
      {!resolved.status && raw !== '' && <option value={raw}>{UNKNOWN_STATUS_LABEL}</option>}
      <StatusOptions exclude={exclude} handOnly={handOnly} current={resolved.id} />
    </select>
  )
}

export const labelOf = (value: unknown, statuses: Parameters<typeof resolveStatus>[1]) => statusName(resolveStatus(value, statuses).status, statuses)
