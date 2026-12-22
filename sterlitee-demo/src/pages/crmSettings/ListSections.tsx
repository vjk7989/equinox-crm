import type { ReactNode } from 'react'
import { freshDefaultLists, maxItemsOf, sanitizeLists, type ConfigItem, type DealStageItem, type Lists, type UnitStatusItem, type VisitState, type VisitStatusItem } from '../../../functions/src/crm/listsLib'
import { ListEditor, listErrors } from './ListEditor'
import { SectionFrame, useDraft, type SectionProps } from './section'

type SimpleName = 'sources' | 'configs' | 'projects' | 'temperatures' | 'paymentModes' | 'milestones' | 'cities' | 'budgetRanges' | 'channelPartners'
const plain = (id: string): ConfigItem => ({ id, label: '', active: true })

// Saves some lists of the document, normalised once more so flags stay consistent (for example the booking stage stays active).
export function useListsSection(props: SectionProps, names: (keyof Lists)[]) {
  const picked = Object.fromEntries(names.map(name => [name, props.settings.lists[name]])) as Partial<Lists>
  const { draft, setDraft, dirty } = useDraft(picked)
  const save = () => {
    props.save(current => ({ ...current, lists: sanitizeLists({ ...current.lists, ...draft }) }))
    props.notify('Saved')
  }
  const reset = () => {
    const base = freshDefaultLists()
    setDraft(Object.fromEntries(names.map(name => [name, base[name]])) as Partial<Lists>)
  }
  return { draft, setDraft, dirty, save, reset }
}

function SimpleLists({ props, title, hint, lists }: { props: SectionProps; title: string; hint: string; lists: { name: SimpleName; title: string; noun: string; color?: boolean }[] }) {
  const { draft, setDraft, dirty, save, reset } = useListsSection(props, lists.map(item => item.name))
  const errors = lists.flatMap(item => listErrors(item.title, (draft[item.name] ?? []) as ConfigItem[], { optional: item.name === 'channelPartners' }))
  return (
    <SectionFrame title={title} hint={hint} dirty={dirty} errors={errors} onSave={save} onReset={reset}>
      {lists.map(item => (
        <div key={item.name}>
          <h3>{item.title}</h3>
          <ListEditor items={(draft[item.name] ?? []) as ConfigItem[]} noun={item.noun} withColor={item.color} max={maxItemsOf(item.name)} blank={plain} onChange={items => setDraft({ ...draft, [item.name]: items })} />
        </div>
      ))}
    </SectionFrame>
  )
}

export const LeadOptionsSection = (props: SectionProps) => (
  <SimpleLists props={props} title="Lead options" hint="The choices offered when a lead is created or edited. Built-in items can be renamed or hidden but not removed; Google Ads leads always use the Google Ads source."
    lists={[{ name: 'sources', title: 'Lead sources', noun: 'Source' }, { name: 'projects', title: 'Projects', noun: 'Project' }, { name: 'configs', title: 'Configurations', noun: 'Configuration' }, { name: 'temperatures', title: 'Temperatures', noun: 'Temperature' }, { name: 'cities', title: 'Cities and areas', noun: 'City' }, { name: 'budgetRanges', title: 'Budget ranges', noun: 'Budget range' }, { name: 'channelPartners', title: 'Channel partners', noun: 'Channel partner' }]} />
)

export const CollectionsSection = (props: SectionProps) => (
  <SimpleLists props={props} title="Collections" hint="Payment modes and milestone names used when recording collections."
    lists={[{ name: 'paymentModes', title: 'Payment modes', noun: 'Mode' }, { name: 'milestones', title: 'Milestones', noun: 'Milestone' }]} />
)

const Flag = ({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean }): ReactNode => (
  <label className="hr-check"><input type="checkbox" checked={checked} disabled={disabled} onChange={event => onChange(event.target.checked)} />{label}</label>
)

export function DealsSection(props: SectionProps) {
  const { draft, setDraft, dirty, save, reset } = useListsSection(props, ['dealStages', 'bookingStage'])
  const stages = (draft.dealStages ?? []) as DealStageItem[]
  // Read from the saved lists: this section does not own (or save) the unit statuses.
  const statuses = props.settings.lists.unitStatuses
  const booking = draft.bookingStage ?? ''
  return (
    <SectionFrame title="Deals" hint="Pipeline stages. A stage that counts as a booking is included in bookings and revenue on the dashboard. Villa becomes: the status the deal's villa takes when the deal reaches that stage." dirty={dirty} errors={[...listErrors('Deal stages', stages), ...(stages.some(item => item.closed) ? [] : ['Deal stages: flag at least one stage as Closed'])]} onSave={save} onReset={reset}>
      <ListEditor items={stages} noun="Stage" withColor blank={id => ({ ...plain(id), countsAsBooking: false, unitStatus: '', closed: false })} onChange={items => setDraft({ ...draft, dealStages: items })}
        extra={(item, update) => <>
          <Flag label="Counts as booking" checked={item.countsAsBooking || item.id === booking} disabled={item.id === booking} onChange={value => update({ countsAsBooking: value })} />
          <Flag label="Closed (deal finished)" checked={Boolean(item.closed)} onChange={value => update({ closed: value })} />
          <label className="cset-field"><span>Villa becomes</span>
            <select value={item.unitStatus} onChange={event => update({ unitStatus: event.target.value })}><option value="">Unchanged</option>{statuses.filter(status => status.active || status.id === item.unitStatus).map(status => <option key={status.id} value={status.id}>{status.label}{status.active ? "" : " (hidden)"}</option>)}</select>
          </label>
        </>} />
      <label className="cset-field"><span>Stage a deal moves to when a villa is booked</span>
        <select value={booking} onChange={event => setDraft({ ...draft, bookingStage: event.target.value })}>{stages.filter(item => item.active).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
      </label>
    </SectionFrame>
  )
}

export function InventorySection(props: SectionProps) {
  const { draft, setDraft, dirty, save, reset } = useListsSection(props, ['unitStatuses'])
  const statuses = (draft.unitStatuses ?? []) as UnitStatusItem[]
  return (
    <SectionFrame title="Inventory" hint={'Unit statuses and what they allow. "Booked" is what a villa becomes when it is booked from a deal, so it always stays.'} dirty={dirty} errors={[...listErrors('Unit statuses', statuses), ...(statuses.some(item => item.blocked) ? [] : ['Unit statuses: flag one status as Hold (made by blocking)'])]} onSave={save} onReset={reset}>
      <ListEditor items={statuses} noun="Status" withColor blank={id => ({ ...plain(id), bookable: false, locked: false, available: false, tile: true, blocked: false })} onChange={items => setDraft({ ...draft, unitStatuses: items })}
        extra={(item, update) => (
          <>
            <Flag label="Hold (made by blocking)" checked={Boolean(item.blocked)} onChange={value => update({ blocked: value })} />
            <Flag label="Can be booked" checked={item.bookable} onChange={value => update({ bookable: value })} />
            <Flag label="Locked" checked={item.locked} onChange={value => update({ locked: value })} />
            <Flag label="Counts as available" checked={item.available} onChange={value => update({ available: value })} />
            <Flag label="Show tile" checked={item.tile} onChange={value => update({ tile: value })} />
          </>
        )} />
    </SectionFrame>
  )
}

const VISIT_STATES: { id: VisitState; label: string }[] = [{ id: 'open', label: 'Still to happen' }, { id: 'done', label: 'Happened' }, { id: 'cancelled', label: 'Cancelled or missed' }]

export function VisitStatusEditor({ statuses, onChange }: { statuses: VisitStatusItem[]; onChange: (items: VisitStatusItem[]) => void }) {
  return (
    <ListEditor items={statuses} noun="Status" withColor blank={id => ({ ...plain(id), state: 'open' as VisitState, removeEvent: false })} onChange={onChange}
      extra={(item, update) => (
        <>
          <select aria-label="What this status means" value={item.state} onChange={event => update({ state: event.target.value as VisitState })}>{VISIT_STATES.map(state => <option key={state.id} value={state.id}>{state.label}</option>)}</select>
          {item.state === 'cancelled' && <Flag label="Remove from calendar" checked={item.removeEvent} onChange={value => update({ removeEvent: value })} />}
        </>
      )} />
  )
}
