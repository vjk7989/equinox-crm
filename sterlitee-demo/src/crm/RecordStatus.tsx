import { activeItems, colorOf, labelOf } from '../../functions/src/crm/listsLib'
import { Chip, chipColor } from '../ui'
import { useCrmSettings } from './crmSettings'
import type { RecordConfig } from './recordConfig'
import { StatusChip, StatusSelect } from './StatusSelect'

export function RecordStatusChip({ config, value }: { config: RecordConfig; value: unknown }) {
  const { lists } = useCrmSettings()
  if (config.module === 'leads') return <StatusChip value={value} />
  const stage = String(value)
  return <Chip v={labelOf(lists.dealStages, stage)} color={colorOf(lists.dealStages, stage) ?? chipColor(stage)} />
}

export function RecordStatusSelect({ config, value, disabled, onChange }: { config: RecordConfig; value: unknown; disabled?: boolean; onChange: (statusId: string) => void }) {
  const { lists } = useCrmSettings()
  if (config.module === 'leads') return <StatusSelect value={value} disabled={disabled} onChange={onChange} />
  const stage = String(value)
  // Hidden stages stay out of the list, except the one this deal is already in.
  const options = activeItems(lists.dealStages).map(item => item.id)
  const shown = options.includes(stage) ? options : [stage, ...options]
  return <select value={stage} disabled={disabled} onChange={event => onChange(event.target.value)}>{shown.map(option => <option key={option} value={option}>{labelOf(lists.dealStages, option)}</option>)}</select>
}
