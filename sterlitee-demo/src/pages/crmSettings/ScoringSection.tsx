import { BAND_LABEL, DEFAULT_SCORING, MAX_RULES, sanitizeScoring, type ScoreRule, type ScoringSettings } from '../../../functions/src/crm/scoringLib'
import type { CrmSettings } from '../../crm/crmSettings'
import { SectionFrame, useDraft, type SectionProps } from './section'

type Option = { id: string; label: string }
type FieldChoice = { field: string; label: string; options: Option[] }

// Every list-valued lead field the admin can score: three built-in lists plus each select custom field.
export function scorableFields(settings: CrmSettings): FieldChoice[] {
  const named = (id: string): Option[] => (settings.lists.custom[id]?.items ?? (settings.lists as unknown as Record<string, Option[] | undefined>)[id] ?? []).filter(item => item.id)
  const builtIn: FieldChoice[] = [
    { field: 'source', label: 'Source', options: settings.lists.sources },
    { field: 'config', label: 'Configuration', options: settings.lists.configs },
    { field: 'budgetRange', label: 'Budget', options: settings.lists.budgetRanges },
  ]
  const custom = settings.fields.filter(def => def.entity === 'leads' && def.active && (def.type === 'select' || def.type === 'multiselect') && def.listId)
    .map(def => ({ field: `custom.${def.id}`, label: def.label, options: named(def.listId ?? '') }))
  return [...builtIn, ...custom]
}

const number = (value: string) => (value.trim() === '' ? 0 : Number(value))

export function ScoringSection({ settings, save, notify }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft<ScoringSettings>(settings.scoring)
  const choices = scorableFields(settings)
  const clean = sanitizeScoring(draft)
  const errors = [
    ...(clean.rules.length === draft.rules.length ? [] : ['Every rule needs a field and a value']),
    ...(draft.bands.warm <= draft.bands.hot ? [] : ['The Warm threshold cannot be above Hot']),
  ]
  const setRule = (index: number, change: Partial<ScoreRule>) => setDraft({ ...draft, rules: draft.rules.map((rule, at) => (at === index ? { ...rule, ...change } : rule)) })
  const labelOf = (rule: ScoreRule) => choices.find(item => item.field === rule.field)?.options.find(option => option.id === rule.value)?.label ?? rule.value
  return (
    <SectionFrame title="Scoring" hint="Automatic lead score from 0 to 100. It sets its own Hot, Warm or Cold band and never changes the temperature people set by hand." dirty={dirty} errors={errors}
      onSave={() => { save(current => ({ ...current, scoring: clean })); notify('Saved') }} onReset={() => setDraft(DEFAULT_SCORING)}>
      <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => setDraft({ ...draft, enabled: event.target.checked })} />Scoring is on</label>
      <h3>Points per list value</h3>
      {draft.rules.map((rule, index) => (
        <div className="cset-grid" key={index}>
          <label><span>Field</span><select aria-label={`Rule ${index + 1} field`} value={rule.field} onChange={event => setRule(index, { field: event.target.value, value: '' })}>
            {!choices.some(item => item.field === rule.field) && <option value={rule.field}>{rule.field}</option>}
            {choices.map(item => <option key={item.field} value={item.field}>{item.label}</option>)}</select></label>
          <label><span>Value</span><select aria-label={`Rule ${index + 1} value`} value={rule.value} onChange={event => setRule(index, { value: event.target.value })}>
            <option value="">Choose…</option>
            {!(choices.find(item => item.field === rule.field)?.options ?? []).some(option => option.id === rule.value) && rule.value && <option value={rule.value}>{labelOf(rule)}</option>}
            {(choices.find(item => item.field === rule.field)?.options ?? []).map(option => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
          <label><span>Points</span><input type="number" aria-label={`Rule ${index + 1} points`} value={rule.points} onChange={event => setRule(index, { points: number(event.target.value) })} /></label>
          <button className="btn" onClick={() => setDraft({ ...draft, rules: draft.rules.filter((_, at) => at !== index) })}>Remove</button>
        </div>
      ))}
      <button className="btn" disabled={draft.rules.length >= MAX_RULES} onClick={() => setDraft({ ...draft, rules: [...draft.rules, { field: choices[0]?.field ?? 'source', value: '', points: 10 }] })}>Add rule</button>
      <h3>Points per event</h3>
      <div className="cset-grid">
        <label><span>Visit done: points each</span><input type="number" value={draft.events.visitDone.points} onChange={event => setDraft({ ...draft, events: { ...draft.events, visitDone: { ...draft.events.visitDone, points: number(event.target.value) } } })} /></label>
        <label><span>Visit done: counted up to</span><input type="number" value={draft.events.visitDone.max} onChange={event => setDraft({ ...draft, events: { ...draft.events, visitDone: { ...draft.events.visitDone, max: number(event.target.value) } } })} /></label>
        <label><span>Call connected: points each</span><input type="number" value={draft.events.callConnected.points} onChange={event => setDraft({ ...draft, events: { ...draft.events, callConnected: { ...draft.events.callConnected, points: number(event.target.value) } } })} /></label>
        <label><span>Call connected: counted up to</span><input type="number" value={draft.events.callConnected.max} onChange={event => setDraft({ ...draft, events: { ...draft.events, callConnected: { ...draft.events.callConnected, max: number(event.target.value) } } })} /></label>
      </div>
      <h3>Quiet leads</h3>
      <div className="cset-grid">
        <label><span>Points lost per quiet day</span><input type="number" value={draft.decayPerDay} onChange={event => setDraft({ ...draft, decayPerDay: number(event.target.value) })} /></label>
        <label><span>Days without contact before it starts</span><input type="number" value={draft.graceDays} onChange={event => setDraft({ ...draft, graceDays: number(event.target.value) })} /></label>
      </div>
      <h3>Bands</h3>
      <div className="cset-grid">
        <label><span>{BAND_LABEL.hot} from score</span><input type="number" value={draft.bands.hot} onChange={event => setDraft({ ...draft, bands: { ...draft.bands, hot: number(event.target.value) } })} /></label>
        <label><span>{BAND_LABEL.warm} from score</span><input type="number" value={draft.bands.warm} onChange={event => setDraft({ ...draft, bands: { ...draft.bands, warm: number(event.target.value) } })} /></label>
      </div>
      <h3>Sales forecast</h3>
      <div className="cset-grid">
        {(['hot', 'warm', 'cold'] as const).map(band => <label key={band}><span>{BAND_LABEL[band]} leads: booking chance multiplier</span><input type="number" step="0.1" min={0} max={3} aria-label={`${BAND_LABEL[band]} forecast multiplier`} value={draft.forecastFactor[band]} onChange={event => setDraft({ ...draft, forecastFactor: { ...draft.forecastFactor, [band]: number(event.target.value) } })} /></label>)}
      </div>
      <p className="hr-muted">Below the Warm score a lead is {BAND_LABEL.cold}. Scores are recalculated whenever a lead changes and every night.</p>
    </SectionFrame>
  )
}
