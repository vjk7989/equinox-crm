import { useEffect, useRef, type ReactNode } from 'react'
import type { GreCategoryId, GreFieldKey } from '../../functions/src/crm/greLib'
import type { GreConfig } from './greApi'
import { visibleFields, type GreValues, type LookupNote, type VisibleField } from './greForm'
import { GrePortrait, type PortraitValue } from './GrePortrait'

export const LOOKUP_DEBOUNCE_MS = 450

type Props = {
  config: GreConfig
  step: 1 | 2 | 3 | 4
  // Step 4 only: false shows the host's fields, true the guest's consent; unset shows both.
  guest?: boolean
  category: GreCategoryId | ''
  values: GreValues
  bad: string[]
  photo: PortraitValue
  note: LookupNote | null
  cpMatched: boolean
  onCategory: (c: GreCategoryId | '') => void
  onValue: (key: string, value: string) => void
  onPhoto: (p: PortraitValue) => void
  onLookup: (mobile: string) => void
  onSwitchCp: () => void
}

const WIDE: GreFieldKey[] = ['name', 'location']
const CP_FIELDS: GreFieldKey[] = ['cpName', 'cpCompany', 'cpMobile', 'leadRegDate']
const LIVING: GreFieldKey[] = ['location', 'residenceStatus', 'purpose', 'budget', 'possession', 'loan']
const VILLA: GreFieldKey[] = ['villaType', 'plotSize', 'configuration', 'facing', 'source']
const PARTNER: GreFieldKey[] = ['cpCategory', 'teamSize', 'focus', 'empanelment']
const VISIT_TYPES = ['Fresh Visit', 'Revisit']

const Card = ({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) => (
  <div className="gd-card">
    <h3>{title}</h3>
    {sub && <p className="gd-sub">{sub}</p>}
    <div className="gd-grid">{children}</div>
  </div>
)

export function GreSteps(props: Props) {
  const { config, step, guest, category, values, bad, photo, note, cpMatched, onCategory, onValue, onPhoto, onLookup, onSwitchCp } = props
  const isCp = category === 'cp'
  const mobile = values.mobile ?? ''
  const lookupRef = useRef(onLookup)
  lookupRef.current = onLookup

  // Debounced returning-visitor / CP-registration check while the mobile is being typed.
  useEffect(() => {
    if (step !== 2 || !category) return
    const timer = setTimeout(() => lookupRef.current(mobile), LOOKUP_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [mobile, step, category])

  const label = (field: VisibleField) => (
    <label className={field.required ? 'gd-req' : ''} htmlFor={`gd-${field.def.key}`}>
      {field.label}
    </label>
  )
  const isBad = (key: string) => bad.includes(key)
  const cls = (key: string) => `gd-in${isBad(key) ? ' gd-bad' : ''}`

  const control = (field: VisibleField): ReactNode => {
    const { def, options } = field
    const key = def.key
    const value = values[key] ?? ''
    const id = `gd-${key}`
    switch (def.kind) {
      case 'chips':
        return (
          <div className={`gd-chips${isBad(key) ? ' gd-bad' : ''}`} role="group" aria-label={field.label}>
            {options.map(option => (
              <button
                key={option}
                type="button"
                className={`gd-chip${value === option ? ' gd-on' : ''}`}
                aria-pressed={value === option}
                onClick={() => onValue(key, value === option && !field.required ? '' : option)}
              >
                {option}
              </button>
            ))}
          </div>
        )
      case 'readonly':
        return (
          <div className="gd-chips" aria-label={field.label}>
            {VISIT_TYPES.map(option => (
              <span key={option} className={`gd-chip${(value || VISIT_TYPES[0]) === option ? ' gd-on' : ''}`} style={{ display: 'inline-flex', alignItems: 'center' }}>
                {option}
              </span>
            ))}
          </div>
        )
      case 'host':
        return (
          <select id={id} className={cls(key)} value={value} onChange={e => onValue(key, e.target.value)}>
            <option value="">{key === 'managedBy' ? 'Select host' : key === 'groupCreatedBy' ? 'Not yet' : '—'}</option>
            {config.hosts.map(host => (
              <option key={host.email} value={host.email}>
                {host.name}
              </option>
            ))}
          </select>
        )
      case 'textarea':
        return <textarea id={id} className={cls(key)} value={value} placeholder="Anything the sales team should know" onChange={e => onValue(key, e.target.value)} />
      case 'phone':
        return (
          <input
            id={id}
            className={cls(key)}
            inputMode="numeric"
            maxLength={16}
            value={value}
            placeholder={key === 'mobile' || key === 'cpMobile' ? `${config.phoneLength}-digit mobile` : 'Optional'}
            onChange={e => onValue(key, e.target.value)}
          />
        )
      case 'email':
        return <input id={id} className={cls(key)} type="email" inputMode="email" autoCapitalize="off" value={value} placeholder="name@example.com" onChange={e => onValue(key, e.target.value)} />
      case 'date':
        return <input id={id} className={cls(key)} type="date" value={value} onChange={e => onValue(key, e.target.value)} />
      default: {
        const listed = key === 'location' || key === 'officeLocation'
        return (
          <input
            id={id}
            className={cls(key)}
            list={listed ? 'gd-locs' : undefined}
            autoCapitalize={key === 'rera' ? 'characters' : 'words'}
            maxLength={def.max}
            value={value}
            onChange={e => onValue(key, e.target.value)}
          />
        )
      }
    }
  }

  const noteBox = note && (
    <div key="note" className={`gd-note gd-full gd-${note.tone}`} role="status">
      {note.lines.map(line => (
        <div key={line}>{line}</div>
      ))}
      {note.offerSwitch && (
        <button type="button" onClick={onSwitchCp}>
          Switch to CP Customer
        </button>
      )}
    </div>
  )

  const render = (keys: GreFieldKey[] | null, exclude: GreFieldKey[] = [], noteAfter?: GreFieldKey[]) => {
    if (!category) return []
    const fields = visibleFields(config, category, step, { cpMatched }).filter(f => f.def.kind !== 'category' && f.def.kind !== 'consent')
      .filter(f => (keys ? keys.includes(f.def.key) : !exclude.includes(f.def.key)))
    const lastNoteKey = noteAfter ? [...fields].reverse().find(f => noteAfter.includes(f.def.key))?.def.key : undefined
    const out: ReactNode[] = []
    for (const field of fields) {
      const wide = field.def.kind === 'chips' || field.def.kind === 'textarea' || field.def.kind === 'readonly' || WIDE.includes(field.def.key)
      out.push(
        <div key={field.def.key} className={`gd-f${wide ? ' gd-full' : ''}`}>
          {field.def.kind === 'chips' || field.def.kind === 'readonly' ? <span className={`gd-lbl${field.required ? ' gd-req' : ''}`}>{field.label}</span> : label(field)}
          {control(field)}
        </div>,
      )
      if (field.def.key === lastNoteKey) out.push(noteBox)
    }
    return out
  }
  const nonEmpty = (nodes: ReactNode[]) => nodes.length > 0

  if (step === 1) {
    const categories = (Object.keys(config.categories) as GreCategoryId[]).filter(id => config.categories[id])
    const chosen = category ? config.categories[category] : undefined
    return (
      <section className="gd-step gd-on">
        <div className="gd-card">
          <h3>Visitor category</h3>
          <p className="gd-sub">Choose how this visitor has arrived. Each category is logged to its own register.</p>
          <div className={`gd-tiles${isBad('category') ? ' gd-bad' : ''}`} role="group" aria-label="Select visitor category">
            {categories.map(id => (
              <button key={id} type="button" className={`gd-tile${category === id ? ' gd-on' : ''}`} aria-pressed={category === id} onClick={() => onCategory(id)}>
                {config.categories[id]?.label}
              </button>
            ))}
          </div>
          {categories.length === 0 && <p className="gd-cat-hint" role="alert">No visitor categories are set up. Ask an admin to add them in Settings → GRE desk.</p>}
          <p className="gd-cat-hint">{chosen ? chosen.hint : 'Select a category to begin the check-in.'}</p>
        </div>
        {category && (
          <div className={`gd-card${isBad('photo') ? ' gd-bad' : ''}`}>
            <h3>{isCp ? 'Partner portrait' : 'Guest portrait'}</h3>
            <p className="gd-sub">A quick portrait helps our team greet every visitor by name on their return.</p>
            <GrePortrait value={photo} onChange={onPhoto} allowed={config.permissions.photos} active={!!category} />
          </div>
        )}
      </section>
    )
  }

  if (step === 2) {
    const main = render(null, CP_FIELDS, ['company', 'altMobile', 'mobile'])
    const cp = render(CP_FIELDS)
    return (
      <section className="gd-step gd-on">
        <datalist id="gd-locs">{config.options.location?.map(l => <option key={l} value={l} />)}</datalist>
        {nonEmpty(main) && (
          <Card title={isCp ? 'Partner information' : 'Guest information'} sub={isCp ? 'Details of the channel partner visiting today.' : 'Contact details of the primary visitor.'}>
            {main}
          </Card>
        )}
        {nonEmpty(cp) && (
          <Card title="Channel partner" sub="The partner who registered or accompanied this customer.">
            {cp}
          </Card>
        )}
      </section>
    )
  }

  if (step === 3) {
    const living = render(LIVING)
    const villa = render(VILLA)
    const partner = render(PARTNER)
    return (
      <section className="gd-step gd-on">
        <datalist id="gd-locs">{config.options.location?.map(l => <option key={l} value={l} />)}</datalist>
        {nonEmpty(living) && (
          <Card title="Living & purpose" sub="A few quick questions so we can tailor the walkthrough.">
            {living}
          </Card>
        )}
        {nonEmpty(villa) && (
          <Card title="Villa preference" sub="“Undecided” is a perfectly good answer.">
            {villa}
          </Card>
        )}
        {nonEmpty(partner) && (
          <Card title="Partner profile" sub="Helps us place the partner in the right engagement track.">
            {partner}
          </Card>
        )}
      </section>
    )
  }

  const host = render(null)
  const showHost = guest !== true
  const showConsent = guest !== false
  return (
    <section className="gd-step gd-on">
      {showHost && nonEmpty(host) && (
        <Card title="Host desk" sub="For the Sterlitee team.">
          {host}
        </Card>
      )}
      {guest === false && category && <p className="gd-handover">When you are done, please hand the tablet to our guest.</p>}
      {guest === true && <p className="gd-handover">Please hand the tablet to our guest. Read and tick below, then press Complete check-in.</p>}
      {showConsent && category && (
        <div className="gd-card">
          <label className={`gd-consent${isBad('consent') ? ' gd-bad' : ''}`}>
            <input type="checkbox" checked={values.consent === '1'} onChange={e => onValue('consent', e.target.checked ? '1' : '')} />
            <p>{config.texts.consent}</p>
          </label>
          {config.waOptIn.show && <label className="gd-consent">
            <input type="checkbox" checked={values.waOptIn === '1'} onChange={e => onValue('waOptIn', e.target.checked ? '1' : '')} />
            <p>{config.waOptIn.label}</p>
          </label>}
        </div>
      )}
    </section>
  )
}
