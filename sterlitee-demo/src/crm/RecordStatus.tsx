import * as D from '../data'
import { Chip } from '../ui'
import type { RecordConfig } from './recordConfig'
import { StatusChip, StatusSelect } from './StatusSelect'

export function RecordStatusChip({ config, value }: { config: RecordConfig; value: unknown }) {
  return config.module === 'leads' ? <StatusChip value={value} /> : <Chip v={String(value)} />
}

export function RecordStatusSelect({ config, value, disabled, onChange }: { config: RecordConfig; value: unknown; disabled?: boolean; onChange: (statusId: string) => void }) {
  if (config.module === 'leads') return <StatusSelect value={value} disabled={disabled} onChange={onChange} />
  const stage = String(value)
  const options: readonly string[] = (D.DEAL_STAGES as readonly string[]).includes(stage) ? D.DEAL_STAGES : [stage, ...D.DEAL_STAGES]
  return <select value={stage} disabled={disabled} onChange={event => onChange(event.target.value)}>{options.map(option => <option key={option}>{option}</option>)}</select>
}
