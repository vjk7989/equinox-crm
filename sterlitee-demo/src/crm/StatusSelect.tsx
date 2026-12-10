import { Chip } from '../ui'
import { useCrm } from './context'
import { resolveStatus, statusName, UNKNOWN_STATUS_LABEL } from './leadStatuses'

export function StatusChip({ value }: { value: unknown }) {
  const { statuses } = useCrm()
  const { status } = resolveStatus(value, statuses)
  return <Chip v={status ? status.label : UNKNOWN_STATUS_LABEL} color={status ? status.color : 'gray'} />
}

export function StatusOptions({ exclude }: { exclude?: string }) {
  const { groups } = useCrm()
  return <>{groups.map(group => {
    const options = group.statuses.filter(status => status.id !== exclude)
    return options.length ? <optgroup key={group.name} label={group.name}>{options.map(status => <option key={status.id} value={status.id}>{status.label}</option>)}</optgroup> : null
  })}</>
}

type StatusSelectProps = { value: unknown; onChange: (statusId: string) => void; allLabel?: string; disabled?: boolean; exclude?: string }

export function StatusSelect({ value, onChange, allLabel, disabled, exclude }: StatusSelectProps) {
  const { statuses } = useCrm()
  const resolved = resolveStatus(value, statuses)
  const raw = allLabel !== undefined && value === '' ? '' : resolved.id
  return (
    <select value={raw} disabled={disabled} onChange={event => onChange(event.target.value)}>
      {allLabel !== undefined && <option value="">{allLabel}</option>}
      {!resolved.status && raw !== '' && <option value={raw}>{UNKNOWN_STATUS_LABEL}</option>}
      <StatusOptions exclude={exclude} />
    </select>
  )
}

export const labelOf = (value: unknown, statuses: Parameters<typeof resolveStatus>[1]) => statusName(resolveStatus(value, statuses).status, statuses)
