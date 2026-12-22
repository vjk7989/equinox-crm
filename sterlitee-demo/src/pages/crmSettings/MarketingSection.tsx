import { DEFAULT_MARKETING, sanitizeMarketing, type Channel, type MarketingSettings } from '../../../functions/src/marketing/mktLib'
import { toPaise } from '../../../functions/src/crm/moneyLib'
import { Button } from '../../ui/Button'
import { SectionFrame, useDraft, type SectionProps } from './section'

// Lists and amounts are edited as text, so a half-typed comma or decimal point stays on screen.
export type MarketingForm = {
  channels: Channel[]
  groups: { id: string; label: string; channelId: string; sources: string }[]
  percents: string; cpl: string; inApp: boolean; email: boolean
}

// A name holding a comma is written in double quotes, as in a CSV file.
const listed = (names: string[]) => names.map(name => (/,|^"/.test(name) ? `"${name.replace(/"/g, '""')}"` : name)).join(', ')
const parts = (text: string) => (text.match(/\s*"(?:[^"]|"")*"(?=\s*(?:,|$))|[^,]+/g) ?? [])
  .map(item => item.trim()).map(item => (/^".*"$/.test(item) ? item.slice(1, -1).replace(/""/g, '"').trim() : item)).filter(Boolean)

export const formOf = ({ channels, sourceGroups, alerts }: MarketingSettings): MarketingForm => ({
  channels, groups: sourceGroups.map(group => ({ ...group, sources: listed(group.sources) })),
  percents: alerts.budgetPercents.join(', '), cpl: alerts.cplPaise ? String(alerts.cplPaise / 100) : '', inApp: alerts.inApp, email: alerts.email,
})

const paiseOrNull = (rupees: string): number | null => {
  if (!rupees.trim()) return 0
  try { return toPaise(rupees) } catch { return null }
}

export const settingsOf = (form: MarketingForm): MarketingSettings => sanitizeMarketing({
  channels: form.channels,
  sourceGroups: form.groups.map(group => ({ ...group, sources: parts(group.sources) })),
  alerts: { budgetPercents: parts(form.percents).map(Number), cplPaise: paiseOrNull(form.cpl) ?? 0, inApp: form.inApp, email: form.email },
})

// Everything the sanitizer would drop without saying is refused here instead.
export function marketingErrors(form: MarketingForm): string[] {
  const out: string[] = []
  if (form.channels.some(channel => !channel.label.trim())) out.push('Give every channel a name')
  if (form.groups.some(group => !group.label.trim())) out.push('Give every source group a name')
  if (form.groups.some(group => !form.channels.some(channel => channel.id === group.channelId))) out.push('Choose a channel for every source group')
  if ([...form.channels, ...form.groups].some(item => item.label.trim().length > 80)) out.push('A channel or group name can be up to 80 characters')
  if (form.groups.some(group => parts(group.sources).some(source => source.length > 100))) out.push('A source name can be up to 100 characters')
  const sources = form.groups.flatMap(group => parts(group.sources).map(source => source.toLowerCase()))
  const twice = sources.find((source, index) => sources.indexOf(source) !== index)
  if (twice) out.push(`"${twice}" is listed twice. A source can count in one group only.`)
  if (parts(form.percents).some(value => !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 1000) || parts(form.percents).length > 10) out.push('Budget percents must be up to 10 whole numbers from 1 to 1000, separated by commas')
  if (paiseOrNull(form.cpl) === null) out.push('Enter a valid cost per lead limit, or leave it empty')
  return out
}

// Random, never counted: spend and budgets keep the id of a removed channel and would count for a new one.
const newId = () => `custom-${crypto.randomUUID().slice(0, 8)}`

function MarketingFormView({ settings, save, notify }: SectionProps) {
  const saved = sanitizeMarketing(settings.marketing)
  const { draft, setDraft, dirty } = useDraft(formOf(saved))
  const set = (patch: Partial<MarketingForm>) => setDraft({ ...draft, ...patch })
  const channel = (id: string, patch: Partial<Channel>) => set({ channels: draft.channels.map(item => (item.id === id ? { ...item, ...patch } : item)) })
  const group = (id: string, patch: Partial<MarketingForm['groups'][number]>) => set({ groups: draft.groups.map(item => (item.id === id ? { ...item, ...patch } : item)) })
  const commit = () => {
    save(current => ({ ...current, marketing: settingsOf(draft) }))
    notify('Saved')
  }
  return (
    <SectionFrame title="Marketing" hint="Channels, which lead sources count in them, and budget alerts." dirty={dirty} errors={marketingErrors(draft)} onSave={commit} onReset={() => setDraft(formOf(DEFAULT_MARKETING))}>
      <div>
        <h3>Channels</h3>
        <p className="hr-muted">Spend and budgets are entered per channel. A channel is retired by unticking In use, so old figures keep their name. One channel takes the Meta spend synced from the ad account.</p>
        {draft.channels.map(item => (
          <div className="cset-grid" key={item.id}>
            <label><span>Channel name</span><input value={item.label} onChange={event => channel(item.id, { label: event.target.value })} /></label>
            <label className="hr-check"><input type="checkbox" checked={item.active} onChange={event => channel(item.id, { active: event.target.checked })} />In use</label>
            <label className="hr-check"><input type="radio" name="mkt-synced" checked={item.metaSynced} onChange={() => set({ channels: draft.channels.map(other => ({ ...other, metaSynced: other.id === item.id })) })} />Takes synced Meta spend</label>
          </div>
        ))}
        <Button size="sm" onClick={() => set({ channels: [...draft.channels, { id: newId(), label: '', active: true, metaSynced: false }] })}>Add channel</Button>
      </div>
      <div>
        <h3>Source groups</h3>
        <p className="hr-muted">A lead counts under the channel of the group that names its first source, including utm_source values from links. Anything not listed shows as Unmapped sources. Put a source name that has a comma in double quotes.</p>
        {draft.groups.map(item => (
          <div className="cset-grid" key={item.id}>
            <label><span>Group name</span><input value={item.label} onChange={event => group(item.id, { label: event.target.value })} /></label>
            <label><span>Channel</span>
              <select value={item.channelId} onChange={event => group(item.id, { channelId: event.target.value })}>
                <option value="">Choose a channel</option>
                {draft.channels.map(option => <option key={option.id} value={option.id}>{option.label || option.id}</option>)}
              </select>
            </label>
            <label><span>Sources (comma separated)</span><input value={item.sources} onChange={event => group(item.id, { sources: event.target.value })} /></label>
            <Button size="sm" onClick={() => set({ groups: draft.groups.filter(other => other.id !== item.id) })}>Remove group</Button>
          </div>
        ))}
        <p className="hr-muted">Lead sources in use: {listed(settings.lists.sources.filter(source => source.active).map(source => source.label))}</p>
        <Button size="sm" onClick={() => set({ groups: [...draft.groups, { id: newId(), label: '', channelId: '', sources: '' }] })}>Add source group</Button>
      </div>
      <div>
        <h3>Alerts</h3>
        <p className="hr-muted">Sent to admins and marketing roles, once per month, channel and limit.</p>
        <div className="cset-grid">
          <label><span>Alert at these percents of a channel budget (empty for none)</span><input inputMode="numeric" value={draft.percents} onChange={event => set({ percents: event.target.value })} /></label>
          <label><span>Alert when cost per lead is above ₹ (empty for none)</span><input inputMode="decimal" value={draft.cpl} onChange={event => set({ cpl: event.target.value })} /></label>
        </div>
        <label className="hr-check"><input type="checkbox" checked={draft.inApp} onChange={event => set({ inApp: event.target.checked })} />Show alerts in the app</label>
        <label className="hr-check"><input type="checkbox" checked={draft.email} onChange={event => set({ email: event.target.checked })} />Also send them by email</label>
        <p className="hr-muted">Email also needs sending switched on under Email.</p>
      </div>
    </SectionFrame>
  )
}

export function MarketingSection(props: SectionProps) {
  return props.isAdmin ? <MarketingFormView {...props} /> : <p className="hr-muted">Only an admin can change marketing settings.</p>
}
