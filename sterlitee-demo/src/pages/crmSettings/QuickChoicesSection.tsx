import { DEFAULT_CALL_OUTCOMES, DEFAULT_FOLLOW_UP_SHORTCUTS, sanitizeFollowUpShortcuts, sanitizeQuickItems, type FollowUpShortcut, type QuickItem } from '../../crm/crmSettings'
import { ListEditor, listErrors } from './ListEditor'
import { SectionFrame, useDraft, type SectionProps } from './section'

const QUICK_LABEL_MAX = 40
const QUICK_MAX_ITEMS = 30
const blankItem = (id: string): QuickItem => ({ id, label: '', active: true })
const blankShortcut = (id: string): FollowUpShortcut => ({ ...blankItem(id), days: 1, time: '10:00' })
const tooLong = (title: string, items: QuickItem[]) => items.some(item => item.label.trim().length > QUICK_LABEL_MAX) ? [`${title}: names can be at most ${QUICK_LABEL_MAX} characters`] : []

// Choices offered in the call log, the follow-up picker (payment modes are edited under Lists). Hidden items stay readable on old records.
export function QuickChoicesSection({ settings, save, notify }: SectionProps) {
  const saved = { callOutcomes: settings.callOutcomes, followUpShortcuts: settings.followUpShortcuts }
  const { draft, setDraft, dirty } = useDraft(saved)
  const errors = [
    ...listErrors('Call outcomes', draft.callOutcomes), ...tooLong('Call outcomes', draft.callOutcomes),
    ...listErrors('Follow-up shortcuts', draft.followUpShortcuts), ...tooLong('Follow-up shortcuts', draft.followUpShortcuts),
  ]
  const onSave = () => {
    save(current => ({
      ...current,
      callOutcomes: sanitizeQuickItems(draft.callOutcomes, DEFAULT_CALL_OUTCOMES),
      followUpShortcuts: sanitizeFollowUpShortcuts(draft.followUpShortcuts),
    }))
    notify('Saved')
  }
  const onReset = () => setDraft({ callOutcomes: DEFAULT_CALL_OUTCOMES, followUpShortcuts: DEFAULT_FOLLOW_UP_SHORTCUTS })
  return (
    <SectionFrame title="Call choices" hint="Hiding a choice removes it from the forms; records that already use it keep showing it." dirty={dirty} errors={errors} onSave={onSave} onReset={onReset}>
      <div><h3>Call outcomes</h3><ListEditor items={draft.callOutcomes} noun="Outcome" max={QUICK_MAX_ITEMS} blank={blankItem} onChange={callOutcomes => setDraft({ ...draft, callOutcomes })} /></div>
      <div>
        <h3>Follow-up shortcuts</h3>
        <p className="hr-muted">Quick choices for the next follow-up. A date picker is always offered as well. Days 0 means today.</p>
        <ListEditor items={draft.followUpShortcuts} noun="Shortcut" max={QUICK_MAX_ITEMS} blank={blankShortcut} onChange={followUpShortcuts => setDraft({ ...draft, followUpShortcuts })}
          extra={(item, update) => <>
            <input className="cset-num" type="number" min={0} max={365} step={1} aria-label={`${item.label || 'Shortcut'} days from today`} value={item.days} onChange={event => update({ days: Math.min(365, Math.max(0, Math.round(Number(event.target.value)) || 0)) })} />
            <span className="hr-muted cset-tag">days at</span>
            <input type="time" aria-label={`${item.label || 'Shortcut'} time`} value={item.time} onChange={event => update({ time: event.target.value || '10:00' })} />
          </>} />
      </div>
    </SectionFrame>
  )
}
