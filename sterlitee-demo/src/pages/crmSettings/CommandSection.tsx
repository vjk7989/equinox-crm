import { BLOCKS, DEFAULT_COMMAND, sanitizeCommand, type Block, type CommandSettings } from '../../../functions/src/command/commandLib'
import { SectionFrame, useDraft, type SectionProps } from './section'

const BLOCK_LABELS: Record<Block, string> = { sales: 'Sales', collections: 'Collections', marketing: 'Marketing', people: 'People', exceptions: 'Exceptions' }
const NUMBERS = [
  ['overdueDays', 'Days late before a payment is an exception', 0, 365],
  ['taskOverdueDays', 'Days late before a task is an exception', 0, 365],
  ['staleLeadDays', 'Days without contact before a lead is an exception', 1, 365],
  ['approvalDays', 'Days waiting before an approval is an exception', 0, 365],
  ['cacheMinutes', 'Minutes before figures are worked out again', 1, 1440],
] as const

// The days are typed as one text; 1 to 4 numbers from 1 to 365.
export const daysOf = (text: string): number[] => text.split(',').map(part => Number(part.trim()))
const validDays = (days: number[]) => days.length >= 1 && days.length <= 4 && days.every(day => Number.isInteger(day) && day >= 1 && day <= 365)

export function CommandSection({ settings, save, notify, roles }: SectionProps) {
  const stored = sanitizeCommand((settings as { command?: unknown }).command)
  const { draft, setDraft, dirty } = useDraft<Omit<CommandSettings, 'windows'> & { windows: string }>({ ...stored, windows: stored.windows.join(', ') })
  const windows = daysOf(draft.windows)
  const errors = [
    ...(validDays(windows) ? [] : ['Periods: 1 to 4 numbers of days, each 1 to 365']),
    ...NUMBERS.filter(([key, , min, max]) => !(Number.isInteger(draft[key]) && draft[key] >= min && draft[key] <= max)).map(([, label, min, max]) => `${label}: ${min} to ${max}`),
  ]
  const onSave = () => {
    save(current => ({ ...current, command: { ...(current as { command?: object }).command, ...draft, windows } }))
    notify('Command centre settings saved')
  }
  return (
    <SectionFrame title="Command centre" hint="Admin always sees every part. A ticked role still sees only what it may read." dirty={dirty} errors={errors} onSave={onSave} onReset={() => setDraft({ ...DEFAULT_COMMAND, windows: DEFAULT_COMMAND.windows.join(', ') })}>
      <label className="in"><span>Periods in days</span><input value={draft.windows} inputMode="numeric" onChange={event => setDraft({ ...draft, windows: event.target.value })} /></label>
      {BLOCKS.map(block => <fieldset key={block}><legend>{BLOCK_LABELS[block]}: who sees it</legend>
        {roles.filter(role => role.id !== 'admin').map(role => <label className="hr-check" key={role.id}><input type="checkbox" checked={draft.blocks[block].includes(role.id)} onChange={event => setDraft({ ...draft, blocks: { ...draft.blocks, [block]: event.target.checked ? [...draft.blocks[block], role.id] : draft.blocks[block].filter(id => id !== role.id) } })} />{role.label}</label>)}
        {draft.blocks[block].filter(id => !roles.some(role => role.id === id)).map(id => <label className="hr-check" key={id}><input type="checkbox" checked onChange={() => setDraft({ ...draft, blocks: { ...draft.blocks, [block]: draft.blocks[block].filter(other => other !== id) } })} />{id} (removed role)</label>)}
      </fieldset>)}
      {NUMBERS.map(([key, label, min, max]) => <label className="in" key={key}><span>{label}</span><input type="number" inputMode="numeric" min={min} max={max} value={draft[key]} onChange={event => setDraft({ ...draft, [key]: Number(event.target.value) })} /></label>)}
    </SectionFrame>
  )
}
