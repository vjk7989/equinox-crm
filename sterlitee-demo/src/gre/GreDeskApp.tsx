import { useCallback, useEffect, useRef, useState } from 'react'
import type { GreCategoryId } from '../../functions/src/crm/greLib'
import {
  greConfig, greLookup, greRecordsLeads, greRecordsVisits, greSubmit, greToday,
  type GreConfig, type GreLeadRow, type GreLookupReply, type GreSubmitResult, type GreTodayRow, type GreVisitRow,
} from './greApi'
import { FRESH_VISIT, applyLookup, collect, emptyValues, idlePhase, validateStep, type GreValues, type LookupNote } from './greForm'
import { EMPTY_PORTRAIT, type PortraitValue } from './GrePortrait'
import { GreSteps } from './GreSteps'
import { maskPhone } from '../crm/mask'
import './greDesk.css'

// onExit is set only when Admin opens the desk from the CRM: Lock desk and Back to CRM return there instead of signing out.
type Props = { onSignOut: () => void; onExit?: () => void }
type View = 'checkin' | 'today' | 'mine' | 'leads' | 'visits'
type Step = 1 | 2 | 3 | 4

const AUTO_RESET_MS = 15000
const TOAST_MS = 3200
const STEP_LABELS: [string, string][] = [['Welcome', 'Category & portrait'], ['Details', 'Contact information'], ['Preferences', 'Requirement profile'], ['Host desk', 'Host notes & guest consent']]

const Crest = ({ className }: { className: string }) => (
  <svg className={className} viewBox="0 0 64 64" aria-hidden="true">
    <g fill="none" stroke="var(--gold, currentColor)" strokeWidth="1.15" strokeLinecap="round">
      <circle cx="32" cy="32" r="30.6" opacity=".9" />
      <circle cx="32" cy="32" r="27.4" opacity=".35" />
      <path d="M19.5 50V34.5a12.5 12.5 0 0 1 25 0V50" />
      <path d="M24.5 50V35.5a7.5 7.5 0 0 1 15 0V50" />
      <path d="M15 50h34" />
      <path d="M29 22.6h6" opacity=".7" />
    </g>
    <path d="M32 9.2l2.3 4.4L32 18l-2.3-4.4z" fill="var(--gold, currentColor)" />
  </svg>
)
const Arches = ({ className }: { className: string }) => (
  <svg className={className} viewBox="0 0 300 300" aria-hidden="true">
    <g fill="none" stroke="var(--gold, currentColor)" strokeWidth="1">
      <path d="M40 300V150a110 110 0 0 1 220 0v150" />
      <path d="M70 300V155a80 80 0 0 1 160 0v145" />
      <path d="M100 300V160a50 50 0 0 1 100 0v140" />
      <path d="M125 300V165a25 25 0 0 1 50 0v135" />
    </g>
  </svg>
)

const clockText = () => {
  const d = new Date()
  return `${d.toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short' })} · ${d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}`
}

export function GreDeskApp({ onSignOut, onExit }: Props) {
  const [config, setConfig] = useState<GreConfig | null>(null)
  const [loadError, setLoadError] = useState('')
  const [view, setView] = useState<View>('checkin')
  const [step, setStep] = useState<Step>(1)
  const [category, setCategory] = useState<GreCategoryId | ''>('')
  const [values, setValues] = useState<GreValues>(emptyValues)
  const [photo, setPhoto] = useState<PortraitValue>(EMPTY_PORTRAIT)
  const [bad, setBad] = useState<string[]>([])
  const [note, setNote] = useState<LookupNote | null>(null)
  const [cpMatched, setCpMatched] = useState(false)
  const [saving, setSaving] = useState(false)
  const [done, setDone] = useState<{ result: GreSubmitResult; first: string; category: GreCategoryId } | null>(null)
  const [toast, setToast] = useState('')
  const [clock, setClock] = useState(clockText)
  const scrollRef = useRef<HTMLDivElement>(null)
  const clientRef = useRef('')
  const lastLook = useRef('')
  const lastReply = useRef<GreLookupReply | null>(null)
  const doneTimer = useRef<ReturnType<typeof setTimeout>>()
  const toastTimer = useRef<ReturnType<typeof setTimeout>>()

  const loadConfig = useCallback(() => {
    setLoadError('')
    greConfig().then(setConfig).catch(() => setLoadError('Couldn’t load the desk settings. Check the connection and try again.'))
  }, [])
  useEffect(loadConfig, [loadConfig])
  // An admin may turn phone hiding on or off while the desk stays open; only that setting is refreshed, so a half-filled entry is untouched.
  useEffect(() => {
    const timer = setInterval(() => { greConfig().then(next => setConfig(current => (current ? { ...current, maskPhones: next.maskPhones } : current)), () => {}) }, 5 * 60_000)
    return () => clearInterval(timer)
  }, [])
  useEffect(() => {
    const timer = setInterval(() => setClock(clockText()), 20000)
    return () => {
      clearInterval(timer)
      clearTimeout(doneTimer.current)
      clearTimeout(toastTimer.current)
    }
  }, [])

  const say = (message: string) => {
    setToast(message)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), TOAST_MS)
  }

  const goStep = (n: Step) => {
    setStep(n)
    setGuest(false)
    scrollRef.current?.scrollTo?.({ top: 0 })
  }

  const resetAll = useCallback(() => {
    clearTimeout(doneTimer.current)
    setDone(null)
    setCategory('')
    setValues(emptyValues())
    setPhoto(EMPTY_PORTRAIT)
    setBad([])
    setNote(null)
    setCpMatched(false)
    setSaving(false)
    clientRef.current = ''
    lastLook.current = ''
    lastReply.current = null
    setStep(1)
    setGuest(false)
  }, [])

  const lock = () => {
    resetAll()
    if (onExit) onExit()
    else onSignOut()
  }

  const setValue = (key: string, value: string) => {
    setValues(v => ({ ...v, [key]: value }))
    setBad(b => b.filter(k => k !== key))
  }

  const changeCategory = (next: GreCategoryId | '') => {
    setCategory(next)
    setBad(b => b.filter(k => k !== 'category'))
    lastLook.current = ''
    if (lastReply.current && next) {
      const r = applyLookup(values, lastReply.current, next)
      setValues(r.values)
      setNote(r.note)
      setCpMatched(next === 'cpCustomer' && !!lastReply.current.registration)
    } else setNote(null)
  }

  const onPhoto = useCallback((p: PortraitValue) => {
    setPhoto(p)
    setBad(b => b.filter(k => k !== 'photo'))
  }, [])

  const lookup = (mobile: string) => {
    if (!config || !category) return
    const m = mobile.replace(/\D/g, '').slice(-config.phoneLength)
    if (m.length < config.phoneLength) {
      setValues(v => (v.visitType === 'Revisit' ? { ...v, visitType: FRESH_VISIT } : v))
      setNote(null)
      setCpMatched(false)
      lastLook.current = ''
      lastReply.current = null
      return
    }
    const key = `${category}:${m}`
    if (key === lastLook.current) return
    lastLook.current = key
    greLookup({ mobile: m, category })
      .then(reply => {
        if (lastLook.current !== key) return
        lastReply.current = reply
        const r = applyLookup(values, reply, category)
        setValues(prev => applyLookup(prev, reply, category).values)
        setNote(r.note)
        setCpMatched(category === 'cpCustomer' && !!reply.registration)
      })
      .catch(() => lastLook.current === key && setNote(null))
  }

  const switchToCpCustomer = () => {
    changeCategory('cpCustomer')
    goStep(2)
  }

  const submit = () => {
    if (!config || !category) return
    setSaving(true)
    if (!clientRef.current) clientRef.current = crypto.randomUUID()
    const fields = collect(config, values, category)
    greSubmit({ clientRef: clientRef.current, category, fields, photo: photo.data ? { data: photo.data, declined: false } : { declined: photo.declined } })
      .then(result => {
        setDone({ result, first: String(fields.name ?? '').split(/\s+/)[0], category })
        clearTimeout(doneTimer.current)
        doneTimer.current = setTimeout(resetAll, AUTO_RESET_MS)
      })
      .catch((e: unknown) => say((e instanceof Error && e.message) || 'Couldn’t save. Check the connection and try again.'))
      .finally(() => setSaving(false))
  }

  const pickCategory = (next: GreCategoryId | '') => {
    changeCategory(next)
    if (next && config && !config.permissions.photos) goStep(2)
  }

  const next = () => {
    if (!config) return
    const check = validateStep(config, category, step, handOver ? { ...values, consent: '1' } : values, photo, { cpMatched })
    if (!check.ok) {
      setBad(check.bad)
      say(check.message)
      return
    }
    setBad([])
    if (handOver) setGuest(true)
    else if (step < 4) goStep((step + 1) as Step)
    else submit()
  }

  // Staff views load when opened; each exists only while its toggle is on.
  const [rows, setRows] = useState<{ today: GreTodayRow[]; mine: GreTodayRow[]; leads: GreLeadRow[]; visits: GreVisitRow[] }>({ today: [], mine: [], leads: [], visits: [] })
  const [rowsError, setRowsError] = useState('')
  const [guest, setGuest] = useState(false)
  // The consent screen is the guest's; the host's step is checked as if consent were already given.
  const handOver = step === 4 && !guest && values.consent !== '1'
  const [countdown, setCountdown] = useState<number | null>(null)
  const touched = useRef(Date.now())
  const idleWatch = useRef({ seconds: 0, active: false })
  idleWatch.current = { seconds: config?.idleSeconds ?? 0, active: view === 'checkin' && !done && (category !== '' || step > 1) }
  useEffect(() => {
    const touch = () => { touched.current = Date.now(); setCountdown(null) }
    const tick = setInterval(() => {
      const { seconds, active } = idleWatch.current
      const idle = active ? idlePhase((Date.now() - touched.current) / 1000, seconds) : { phase: 'active' as const, remaining: 0 }
      if (idle.phase === 'clear') { resetAll(); touched.current = Date.now(); setCountdown(null) } else setCountdown(idle.phase === 'warn' ? idle.remaining : null)
    }, 1000)
    window.addEventListener('pointerdown', touch)
    window.addEventListener('keydown', touch)
    return () => { clearInterval(tick); window.removeEventListener('pointerdown', touch); window.removeEventListener('keydown', touch) }
  }, [resetAll])
  const openView = (v: View) => {
    setView(v)
    setRowsError('')
    const fail = () => setRowsError('Couldn’t load this list.')
    if (v === 'today') greToday({ scope: 'today' }).then(r => setRows(s => ({ ...s, today: r }))).catch(fail)
    if (v === 'mine') greToday({ scope: 'mine' }).then(r => setRows(s => ({ ...s, mine: r }))).catch(fail)
    if (v === 'leads') greRecordsLeads().then(r => setRows(s => ({ ...s, leads: r }))).catch(fail)
    if (v === 'visits') greRecordsVisits().then(r => setRows(s => ({ ...s, visits: r }))).catch(fail)
  }

  if (!config) {
    return (
      <div className="gre-desk">
        <div className="gd-disabled" role="status">
          {loadError || 'Opening the welcome desk…'}
          {loadError && (
            <p className="gd-actions-gap">
              <button className="gd-btn gd-navy" type="button" onClick={loadConfig}>Try again</button>{' '}
              {onExit && <><button className="gd-btn gd-ghost" type="button" onClick={onExit}>Back to CRM</button>{' '}</>}
              <button className="gd-btn gd-ghost" type="button" onClick={onSignOut}>Sign out</button>
            </p>
          )}
        </div>
      </div>
    )
  }

  const p = config.permissions
  const tabs: { id: View; label: string }[] = [
    ...(p.checkIn ? [{ id: 'checkin' as View, label: 'Check-in' }] : []),
    ...(p.todayList ? [{ id: 'today' as View, label: 'Today’s check-ins' }] : []),
    ...(p.ownHistory ? [{ id: 'mine' as View, label: 'My past check-ins' }] : []),
    ...(p.readLeads ? [{ id: 'leads' as View, label: 'Leads' }] : []),
    ...(p.readVisits ? [{ id: 'visits' as View, label: 'Visits' }] : []),
  ]
  const isCp = category === 'cp'
  const titles = ['Welcome to Regal Park', isCp ? 'Partner details' : 'Guest details', isCp ? 'Partner profile' : 'Requirement profile', guest ? 'Guest consent' : 'Host desk']
  const categoryLabel = category ? config.categories[category]?.label ?? '' : ''
  // With check-in off the Check-in view stays as the notice; other tabs still open from the bar.
  const activeView: View = view === 'checkin' || tabs.some(t => t.id === view) ? view : tabs[0]?.id ?? 'checkin'

  const table = (head: string[], body: string[][]) =>
    body.length ? (
      <div className="tbl-wrap gd-list-wrap"><table className="gd-list">
        <thead><tr>{head.map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>{body.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</tbody>
      </table></div>
    ) : <p className="gd-empty">{rowsError || 'Nothing to show yet.'}</p>

  const staffView = () => {
    if (activeView === 'today' || activeView === 'mine') {
      const list = activeView === 'today' ? rows.today : rows.mine
      return table(['#', 'Time', 'Visitor', 'Category', 'Host'], list.map(r => [String(r.slNo), `${r.date} ${r.time}`, r.name, r.category, r.hostName]))
    }
    if (activeView === 'leads') return table(['Name', 'Phone', 'Status', 'Owner', 'Created'], rows.leads.map(r => [r.name, config.maskPhones ? maskPhone(r.phone) : r.phone, r.status, r.exec, r.created]))
    return table(['When', 'Lead', 'Owner', 'Status'], rows.visits.map(r => [r.when, r.lead, r.exec, r.status]))
  }

  return (
    <div className="gre-desk">
      <div className="gd-app">
        <aside className="gd-rail">
          <Arches className="gd-arches" />
          <div className="gd-mark">
            <span><Crest className="gd-crest" /></span>
            <div className="gd-wm">
              <div className="gd-wm-top">STERLITEE</div>
              <div className="gd-wm-name">Regal Park</div>
              <div className="gd-wm-desc">Luxury Villa Community<br />Electronic City · Bengaluru</div>
            </div>
          </div>
          <div className="gd-rule" />
          <div className="gd-tagline">Discovered. Desired. Destined.</div>
          <ol className="gd-steps">
            {STEP_LABELS.map(([t, s], i) => (
              <li key={t} className={step === i + 1 ? 'gd-on' : step > i + 1 ? 'gd-done' : ''}>
                <span className="gd-n">{i + 1}</span>
                <div><div className="gd-t">{t}</div><div className="gd-s">{i === 2 && isCp ? 'Partner profile' : s}</div></div>
              </li>
            ))}
          </ol>
          <div className="gd-rail-foot">
            <span className="gd-ver">GRE Welcome Desk</span>
            {onExit && <button className="gd-lock" type="button" onClick={onExit}>Back to CRM</button>}
            <button className="gd-lock" type="button" onClick={lock}>Lock desk</button>
          </div>
        </aside>

        <main className="gd-stage">
          <header className="gd-top">
            <div>
              <div className="gd-eyebrow">{activeView === 'checkin' ? `Step ${step} of 4` : 'GRE Welcome Desk'}</div>
              <h1 className="gd-title">{activeView === 'checkin' ? titles[step - 1] : tabs.find(t => t.id === activeView)?.label ?? 'Welcome Desk'}</h1>
            </div>
            <div className="gd-meta">
              {category && activeView === 'checkin' && <span className="gd-pill gd-cat">{categoryLabel}</span>}
              <span className="gd-pill gd-clock">{clock}</span>
            </div>
          </header>
          {(tabs.length > 1 || (!p.checkIn && tabs.length > 0)) && (
            <div className="gd-tabs" role="tablist">
              {tabs.map(t => (
                <button key={t.id} type="button" role="tab" aria-selected={activeView === t.id} className={`gd-tab${activeView === t.id ? ' gd-on' : ''}`} onClick={() => openView(t.id)}>{t.label}</button>
              ))}
            </div>
          )}
          {activeView === 'checkin' && <div className={`gd-progress gd-p${step}`}><i /></div>}

          <div className="gd-scroll" ref={scrollRef}>
            <div className="gd-wrap">
              {!p.checkIn && activeView === 'checkin' ? (
                <div className="gd-disabled" role="status">Check-in disabled by admin</div>
              ) : activeView === 'checkin' ? (
                <GreSteps
                  config={config} step={step} guest={step === 4 ? guest : undefined} category={category} values={values} bad={bad} photo={photo} note={note} cpMatched={cpMatched}
                  onCategory={pickCategory} onValue={setValue} onPhoto={onPhoto} onLookup={lookup} onSwitchCp={switchToCpCustomer}
                />
              ) : (
                <div className="gd-card">{staffView()}</div>
              )}
            </div>
          </div>

          {activeView === 'checkin' && p.checkIn && (
            <footer className="gd-nav">
              <button className={`gd-btn gd-ghost${step === 1 ? ' gd-back-hidden' : ''}`} type="button" onClick={() => (step === 4 && guest ? setGuest(false) : goStep(Math.max(1, step - 1) as Step))}>Back</button>
              <span className="gd-mid">{step === 1 && !category ? 'Choose a visitor category to continue' : categoryLabel}</span>
              <button className="gd-btn gd-gold" type="button" disabled={saving || (step === 1 && !category)} onClick={next}>
                {saving ? 'Saving…' : handOver ? 'Hand to guest' : step === 4 ? 'Complete check-in' : 'Continue'}
              </button>
            </footer>
          )}
        </main>
      </div>

      {countdown !== null && (
        <div className="gd-overlay" role="alertdialog" aria-label="Still there?">
          <div className="gd-idle">
            <h2>Still there?</h2>
            <p>This form clears in {countdown} seconds.</p>
            <button className="gd-btn gd-gold" type="button">I'm still here</button>
          </div>
        </div>
      )}
      {done && (
        <div className="gd-overlay" role="dialog" aria-label="Check-in complete">
          <Arches className="gd-arches" />
          <div className="gd-ov">
            <Crest className="gd-crest" />
            <h2 className="gd-done-title">{done.category === 'cp' ? `Welcome, ${done.first}.` : `Welcome to Regal Park, ${done.first}.`}</h2>
            <p className="gd-done-sub">{config.texts.doneMessage.split('{host}').join(done.result.hostName || 'Your host')}</p>
            <div className="gd-receipt">
              <span>Entry <b>{done.result.slNo}</b></span>
              <span>{done.result.categoryLabel}</span>
              {done.result.refreshment && done.result.refreshment !== 'None' && <span>{done.result.refreshment} on its way</span>}
            </div>
            <div className="gd-timer"><i /></div>
            <button className="gd-btn gd-gold" type="button" onClick={resetAll}>Next visitor</button>
          </div>
        </div>
      )}
      <div className={`gd-toast${toast ? ' gd-on' : ''}`} role="status" aria-live="polite">{toast}</div>
    </div>
  )
}
