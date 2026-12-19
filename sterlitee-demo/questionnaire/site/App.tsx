import { AlertCircle, Check, CheckCircle2, ChevronRight } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import logo from '../../public/brand-logo-h.png'
import { isEmptyAnswer, missingRequired, questionsOf, type Answer, type Bank, type FileRef, type QModule, type Question, type Respondent } from '../../functions/src/qLib'
import { ApiError, getBank, loadResponse, saveResponse, submitResponse } from './api'
import { autoAdvances, moduleFromSearch, moduleLink, parseIntro, parseResume, resumeLink } from './helpers'
import { AnswerInput, answerText } from './inputs'
import { FileBox } from './FileBox'

type Session = { id?: string; editKey?: string; respondent: Respondent; answers: Record<string, Answer>; files: Record<string, FileRef[]>; status: 'draft' | 'submitted'; locked: boolean }
type Screen = 'landing' | 'who' | 'ask' | 'review' | 'done'
type SaveState = 'idle' | 'saving' | 'saved' | 'error'
type Progress = { id: string; editKey: string; answered: number; status: string }

const EMPTY: Session = { respondent: { name: '', role: '', email: '', phone: '' }, answers: {}, files: {}, status: 'draft', locked: false }
const REQUIRED_MSG = 'Please answer this question to continue.'
const NAME_MSG = 'Please enter your name.'
const ADVANCE_MS = 350
type Nav = { key: string; screen: Screen; step: number; moduleId: string }
const FIRST_FIELD = '.stage input:not([type=file]):not([hidden]), .stage textarea, .stage .choice, .stage .scale-btn'
const focusFirstField = () => requestAnimationFrame(() => document.querySelector<HTMLElement>(FIRST_FIELD)?.focus())
const storeKey = (moduleId: string) => `sq:${moduleId}`
const readProgress = (moduleId: string): Progress | null => { try { return JSON.parse(localStorage.getItem(storeKey(moduleId)) ?? 'null') } catch { return null } }
const writeProgress = (moduleId: string, value: Progress) => { try { localStorage.setItem(storeKey(moduleId), JSON.stringify(value)) } catch { /* private mode: resume link still works */ } }

export function App() {
  const [bank, setBank] = useState<Bank | null>(null)
  const [fatal, setFatal] = useState('')
  const [moduleId, setModuleId] = useState('')
  const [screen, setScreen] = useState<Screen>('landing')
  const [session, setSession] = useState<Session>(EMPTY)
  const [step, setStep] = useState(0)
  const [direction, setDirection] = useState<'fwd' | 'back'>('fwd')
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const sessionRef = useRef(session)
  const moduleRef = useRef('')
  const timer = useRef<number>()
  const advance = useRef<number>()
  const [introOpen] = useState(() => window.matchMedia('(min-width: 641px)').matches)
  const busy = useRef(false)
  const dirty = useRef(false)

  const mod: QModule | undefined = bank?.modules.find(item => item.id === moduleId)
  const questions = useMemo(() => (mod ? questionsOf(mod) : []), [mod])
  const question: Question | undefined = questions[step]

  const apply = useCallback((next: Session) => { sessionRef.current = next; setSession(next) }, [])
  const change = (patch: Partial<Session>) => apply({ ...sessionRef.current, ...patch })

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current)
    const current = sessionRef.current
    const target = moduleRef.current
    if (!target || !current.respondent.name.trim() || current.locked) return
    if (busy.current) { dirty.current = true; return }
    busy.current = true
    setSaveState('saving')
    try {
      const result = await saveResponse({ id: current.id, editKey: current.editKey, moduleId: target, respondent: current.respondent, answers: current.answers, files: current.files })
      if (result.editKey) sessionRef.current = { ...sessionRef.current, id: result.id, editKey: result.editKey }
      const saved = sessionRef.current
      if (saved.id && saved.editKey) writeProgress(target, { id: saved.id, editKey: saved.editKey, answered: Object.keys(saved.answers).length, status: saved.status })
      setSession(sessionRef.current)
      setSaveState('saved')
      setError('')
    } catch (problem) {
      if (problem instanceof ApiError && problem.status === 423) change({ locked: true })
      setSaveState('error')
      setError(problem instanceof Error ? problem.message : 'Could not save.')
    } finally {
      busy.current = false
      if (dirty.current) { dirty.current = false; void flush() }
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const queueSave = () => { setSaveState('saving'); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => void flush(), 700) }

  const openModule = useCallback((id: string, loaded?: Session) => {
    moduleRef.current = id
    setModuleId(id)
    setError('')
    const progress = readProgress(id)
    const target = bank?.modules.find(item => item.id === id)
    const list = target ? questionsOf(target) : []
    if (loaded) {
      apply(loaded)
      const firstOpen = list.findIndex(item => isEmptyAnswer(loaded.answers[item.id]))
      setStep(Math.max(0, firstOpen))
      setScreen(loaded.status === 'submitted' || firstOpen < 0 ? 'review' : 'ask')
    } else {
      apply({ ...EMPTY, id: progress?.id, editKey: progress?.editKey })
      setScreen('who')
      if (progress) void loadResponse(progress.id, progress.editKey).then(saved => openModule(id, { ...saved, editKey: progress.editKey })).catch(() => { apply(EMPTY); setScreen('who') })
    }
  }, [apply, bank])

  // First load: question bank, then ?r&k (resume) or ?m (direct module link).
  useEffect(() => {
    getBank().then(setBank).catch(problem => setFatal(problem instanceof Error ? problem.message : 'Could not load the questionnaire.'))
  }, [])
  const started = useRef(false)
  useEffect(() => {
    if (!bank || started.current) return
    started.current = true
    const resume = parseResume(location.search)
    if (resume) {
      loadResponse(resume.id, resume.key)
        .then(saved => { writeProgress(saved.moduleId, { id: resume.id, editKey: resume.key, answered: Object.keys(saved.answers).length, status: saved.status }); openModule(saved.moduleId, { ...saved, editKey: resume.key }) })
        .catch(() => setFatal('This link is not valid any more. Ask the person who sent it for a new one.'))
      return
    }
    const wanted = moduleFromSearch(location.search)
    if (wanted && bank.modules.some(item => item.id === wanted)) openModule(wanted)
  }, [bank, openModule])

  const goTo = (next: number, dir: 'fwd' | 'back') => { window.clearTimeout(advance.current); setDirection(dir); setStep(next); setError('') }

  const next = () => {
    if (!question) return
    window.clearTimeout(advance.current)
    if (question.required && isEmptyAnswer(sessionRef.current.answers[question.id])) { setError(REQUIRED_MSG); focusFirstField(); return }
    void flush()
    if (step + 1 >= questions.length) { setDirection('fwd'); setScreen('review'); setError('') } else goTo(step + 1, 'fwd')
  }
  const back = () => { window.clearTimeout(advance.current); if (step === 0) { setScreen('who'); setError('') } else goTo(step - 1, 'back') }

  const setAnswer = (value: Answer | undefined) => {
    if (!question) return
    const answers = { ...sessionRef.current.answers }
    const before = answers[question.id]
    if (value === undefined || isEmptyAnswer(value)) delete answers[question.id]; else answers[question.id] = value
    change({ answers })
    setError('')
    queueSave()
    window.clearTimeout(advance.current)
    if (autoAdvances(question.type, before, value)) advance.current = window.setTimeout(next, ADVANCE_MS)
  }
  const setFiles = (questionId: string, list: FileRef[]) => { change({ files: { ...sessionRef.current.files, [questionId]: list } }); queueSave() }

  const startAnswering = async () => {
    if (!session.respondent.name.trim()) { setError(NAME_MSG); focusFirstField(); return }
    setError('')
    await flush()
    if (!sessionRef.current.id) return
    const firstOpen = questions.findIndex(item => isEmptyAnswer(sessionRef.current.answers[item.id]))
    goTo(Math.max(0, firstOpen), 'fwd')
    setScreen('ask')
  }

  const submit = async () => {
    const missing = missingRequired(bank!, moduleId, sessionRef.current.answers)
    if (missing.length) { setError('Some required questions are still empty.'); goTo(questions.findIndex(item => item.id === missing[0]), 'back'); setScreen('ask'); return }
    await flush()
    const { id, editKey } = sessionRef.current
    if (!id || !editKey) return
    try {
      await submitResponse(id, editKey)
      change({ status: 'submitted' })
      writeProgress(moduleId, { id, editKey, answered: Object.keys(sessionRef.current.answers).length, status: 'submitted' })
      setScreen('done')
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : 'Could not submit.')
    }
  }

  const copyLink = async () => {
    const { id, editKey } = sessionRef.current
    if (!id || !editKey) return
    const link = resumeLink(location.href, id, editKey)
    try { await navigator.clipboard.writeText(link); setNotice('Link copied') } catch { window.prompt('Copy this link to continue later', link) }
    window.setTimeout(() => setNotice(''), 6000)
  }

  const home = () => { window.clearTimeout(timer.current); window.clearTimeout(advance.current); void flush(); moduleRef.current = ''; setModuleId(''); setScreen('landing') }

  // One history entry per screen so the browser Back button steps back inside the questionnaire.
  const navKey = `${screen}:${moduleId}:${screen === 'ask' ? step : 0}`
  useEffect(() => {
    const current = history.state as Nav | null
    if (current?.key === navKey) return
    const entry: Nav = { key: navKey, screen, step, moduleId }
    if (!current) history.replaceState(entry, '', location.href)
    else history.pushState(entry, '', moduleId ? moduleLink(location.href, moduleId) : location.pathname)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navKey])
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const target = event.state as Nav | null
      window.clearTimeout(advance.current)
      setError('')
      if (!target || !target.moduleId) { home(); return }
      if (target.moduleId !== moduleRef.current) { openModule(target.moduleId); return }
      setDirection('back')
      setStep(target.step)
      setScreen(target.screen)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  })

  // Enter = OK and letters pick options, unless the person is typing.
  useEffect(() => {
    if (screen !== 'ask' || !question) return
    const handler = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      const target = event.target as HTMLElement
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
      if (event.key === 'Enter' && !typing && !target.closest('.nav-btn, .btn, .mini, .top-link, .row-sum, summary')) { event.preventDefault(); next(); return }
      if (typing || event.key.length !== 1) return
      let key = event.key.toUpperCase()
      if (question.type === 'yesno') key = key === 'Y' ? 'A' : key === 'N' ? 'B' : key
      document.querySelector<HTMLButtonElement>(`[data-letter="${key}"]`)?.click()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  })

  useEffect(() => () => { window.clearTimeout(timer.current); window.clearTimeout(advance.current) }, [])

  if (fatal) return <Shell><div className="card center" role="alert"><h1>We could not open this</h1><p>{fatal}</p></div></Shell>
  if (!bank) return <Shell><p className="muted center">Loading…</p></Shell>

  const status = <span className={'status ' + saveState} aria-live="polite">{saveState === 'saving' ? 'Saving…' : saveState === 'saved' ? 'Saved ✓' : saveState === 'error' ? 'Not saved' : ''}</span>
  const header = (
    <>
      {status}
      {session.id && <button type="button" className="top-link" onClick={() => void copyLink()}><span className="long">Copy my link to continue later</span><span className="short">Save link</span></button>}
      {moduleId && <button type="button" className="top-link" onClick={home}><span className="long">All modules</span><span className="short">Modules</span></button>}
    </>
  )
  const errorLine = (
    <p id="q-error" className="error" role="alert" aria-live="assertive">{error && <><AlertCircle size={18} aria-hidden="true" />{error}</>}</p>
  )
  const nameError = error === NAME_MSG
  const requiredError = error === REQUIRED_MSG

  if (screen === 'landing' || !mod) {
    return (
      <Shell>
        <main className="landing">
          <h1>{bank.title}</h1>
          {bank.intro && (() => {
            const { lead, bullets } = parseIntro(bank.intro)
            return (
              <details className="intro" open={introOpen}>
                <summary>About this questionnaire</summary>
                <p className="lead">{lead}</p>
                {bullets.length > 0 && <ul className="bullets">{bullets.map(item => <li key={item}>{item}</li>)}</ul>}
              </details>
            )
          })()}
          <div className="cards">
            {bank.modules.map(item => {
              const progress = readProgress(item.id)
              const total = questionsOf(item).length
              return (
                <button key={item.id} type="button" className="mod-card" onClick={() => openModule(item.id)}>
                  <strong>{item.title}</strong>
                  {item.who && <span>For: {item.who}</span>}
                  <small>About {item.minutes ?? 10} minutes · {total} questions</small>
                  {progress && <span className={'chip' + (progress.status === 'submitted' ? ' done' : '')}>{progress.status === 'submitted' ? '✓ Submitted' : `${progress.answered} of ${total} answered`}</span>}
                  {progress && <progress className="bar" max={total} value={progress.answered} aria-label="Your progress" />}
                  <span className="go">{!progress ? 'Start' : progress.status === 'submitted' ? 'View answers' : 'Continue'}<ChevronRight size={18} aria-hidden="true" /></span>
                </button>
              )
            })}
          </div>
        </main>
      </Shell>
    )
  }

  const total = questions.length
  const barValue = screen === 'who' ? 0 : screen === 'ask' ? step : total
  return (
    <Shell right={header}>
      <progress className="bar" max={total} value={barValue} aria-label="Progress through this module" />
      {notice && screen !== 'done' && <p className="notice" role="status">{notice}</p>}
      {session.locked && <p className="notice warn" role="alert">This response has been locked by Sterlitee and can no longer be changed.</p>}
      <main className="stage">
        {screen === 'who' && (
          <section key="who" className={'slide ' + direction}>
            <p className="eyebrow">{mod.title}</p>
            <h1 id="q-title" tabIndex={-1}>Before we start</h1>
            <p className="lead">{mod.intro} Tell us who is filling this in, so we know who to ask if something needs a follow-up.</p>
            {(['name', 'role', 'email', 'phone'] as const).map(field => (
              <label key={field} className="who-field"><span>{field === 'name' ? 'Your name (required)' : field === 'role' ? 'Your role' : field === 'email' ? 'Email' : 'Phone'}</span>
                <input className="field" autoFocus={field === 'name'} autoComplete={field === 'name' ? 'name' : field === 'role' ? 'organization-title' : field === 'email' ? 'email' : 'tel'} enterKeyHint={field === 'phone' ? 'go' : 'next'} type={field === 'email' ? 'email' : field === 'phone' ? 'tel' : 'text'} maxLength={200} value={session.respondent[field]} aria-invalid={field === 'name' && nameError && !session.respondent.name.trim()} aria-describedby={field === 'name' && nameError ? 'q-error' : undefined}
                  onChange={event => { change({ respondent: { ...sessionRef.current.respondent, [field]: event.target.value } }); setError('') }} onKeyDown={event => { if (event.key === 'Enter') void startAnswering() }} />
                {field === 'name' && nameError && errorLine}
              </label>
            ))}
            {error && !nameError && errorLine}
            <Actions onBack={home} onOk={() => void startAnswering()} okLabel={session.id ? 'Continue' : 'Start'} />
          </section>
        )}
        {screen === 'ask' && question && (
          <section key={question.id} className={'slide ' + direction}>
            <p className="eyebrow">{mod.sections.find(section => section.questions.includes(question))?.title} · {step + 1} of {total}{question.required && <span className={requiredError ? 'req-tag bad' : 'req-tag'}> · Required</span>}</p>
            <h1 id="q-title" tabIndex={-1}>{question.text}{question.required && <span className="req" title="Required"> *</span>}</h1>
            {question.help && <p className="help" id="q-help">{question.help}</p>}
            <AnswerInput question={question} value={session.answers[question.id]} onChange={setAnswer} onEnter={next} invalid={requiredError && isEmptyAnswer(session.answers[question.id])} describedBy="q-help q-error" />
            {question.upload && <FileBox questionId={question.id} hint={question.uploadHint} files={session.files[question.id] ?? []} creds={session.id && session.editKey ? { id: session.id, editKey: session.editKey } : null} disabled={session.locked} onChange={list => setFiles(question.id, list)} />}
            {error && errorLine}
            <Actions onBack={back} onOk={next} okLabel={step + 1 >= total ? 'Review' : 'OK'} />
          </section>
        )}
        {screen === 'review' && (
          <section key="review" className="slide fwd">
            <h1 id="q-title" tabIndex={-1}>{session.status === 'submitted' ? 'Your answers' : 'Check your answers'}</h1>
            <p className="lead">{session.status === 'submitted' ? 'You can still change anything and press Submit again.' : 'Tap Edit to change an answer. Press Submit when you are happy.'}</p>
            {mod.sections.map(section => (
              <div key={section.id} className="review-sec"><h2>{section.title}</h2>
                {section.questions.map(item => {
                  const files = session.files[item.id] ?? []
                  return (
                    <div key={item.id} className="review-row">
                      <div><p className="review-q">{item.text}</p>
                        <p className={isEmptyAnswer(session.answers[item.id]) ? 'review-a empty' : 'review-a'}>{answerText(item, session.answers[item.id]) || (item.required ? 'Required, not answered' : 'Skipped')}</p>
                        {files.length > 0 && <p className="review-f">{files.length} file{files.length === 1 ? '' : 's'}: {files.map(file => file.name).join(', ')}</p>}</div>
                      <button type="button" className="btn ghost small" onClick={() => { goTo(questions.indexOf(item), 'back'); setScreen('ask') }}>Edit</button>
                    </div>
                  )
                })}
              </div>
            ))}
            {error && errorLine}
            <Actions onBack={() => { goTo(total - 1, 'back'); setScreen('ask') }} onOk={() => void submit()} okLabel="Submit" />
          </section>
        )}
        {screen === 'done' && (
          <section key="done" className="slide fwd center">
            <CheckCircle2 className="tick" size={56} aria-hidden="true" />
            <h1 id="q-title" tabIndex={-1}>Thank you{session.respondent.name ? ', ' + session.respondent.name.split(' ')[0] : ''}!</h1>
            <p className="lead">Your answers for {mod.title} are with the Sterlitee team. You can still change them with your personal link until the team locks them.</p>
            <div className="actions center-actions">
              <div className="copy-row">
                <button type="button" className="btn pri" onClick={() => void copyLink()}>Copy my link</button>
                {notice && <span className="copied" role="status"><Check size={18} aria-hidden="true" />Link copied</span>}
              </div>
              <button type="button" className="btn ghost" onClick={() => setScreen('review')}>Change my answers</button>
              <button type="button" className="btn ghost" onClick={home}>Other modules</button>
            </div>
            <p className="muted small-note">Keep your link private: anyone with it can edit these answers.</p>
          </section>
        )}
      </main>
    </Shell>
  )
}

function Actions({ onBack, onOk, okLabel }: { onBack: () => void; onOk: () => void; okLabel: string }) {
  return (
    <div className="actions">
      <button type="button" className="btn ghost nav-btn" onClick={onBack}>Back</button>
      <button type="button" className="btn pri nav-btn" onClick={onOk}>{okLabel}</button>
      <span className="hint">press <kbd>Enter ↵</kbd></span>
    </div>
  )
}

function Shell({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="shell">
      <header className="top"><img src={logo} alt="Sterlitee" height={28} /><div className="top-r">{right}</div></header>
      {children}
    </div>
  )
}
