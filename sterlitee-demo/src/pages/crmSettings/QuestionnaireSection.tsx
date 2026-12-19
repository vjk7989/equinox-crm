import { useCallback, useEffect, useMemo, useState } from 'react'
import { collection, doc, getDoc, getDocs, setDoc, updateDoc } from 'firebase/firestore'
import { getDownloadURL, ref } from 'firebase/storage'
import { logAudit } from '../../auth/activityLog'
import { auth, db, storage } from '../../firebase'
import { useSubmit } from '../../crm/useSubmit'
import {
  Q_TYPES, SITE_URL, addQuestion, answeredCount, answeredIdsOf, buildSave, flattenAnswer, isAnswered, moduleLink, moveQuestion, responsesToCsv, tableRows, toDate, updateQuestion, visibleQuestions,
  type QBank, type QQuestion, type QResponse,
} from '../../crm/questionnaire'
import type { SectionProps } from './section'

// The bundled bank may not exist yet; a glob keeps the build working either way.
const bundled = Object.values(import.meta.glob('../../../questionnaire/questions.json', { eager: true, import: 'default' }))[0] as QBank | undefined
const EMPTY: QBank = { modules: [] }
const stamp = (value: unknown) => toDate(value)?.toLocaleString() ?? ''
const download = (name: string, body: string, type: string) => {
  const url = URL.createObjectURL(new Blob([type === 'text/csv' ? '\uFEFF' + body : body], { type: `${type};charset=utf-8` }))
  const link = document.createElement('a')
  link.href = url; link.download = name; link.click()
  URL.revokeObjectURL(url)
}

type Tab = 'share' | 'responses' | 'questions'

// Admin-only (the whole settings page is). Reads what the questionnaire site wrote; the question bank is the only thing saved here.
export function QuestionnaireSection({ notify }: SectionProps) {
  const [tab, setTab] = useState<Tab>('share')
  const [bank, setBank] = useState<QBank>(EMPTY)
  const [source, setSource] = useState('')
  const [responses, setResponses] = useState<QResponse[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const loadResponses = useCallback(async () => {
    try {
      const snapshot = await getDocs(collection(db, 'questionnaire_responses'))
      setResponses(snapshot.docs.map(row => ({ ...(row.data() as Omit<QResponse, 'id'>), id: row.id })))
      setLoadError('')
    } catch { setResponses([]); setLoadError("Couldn't load responses. Check your connection or permissions.") }
  }, [])
  useEffect(() => {
    void loadResponses()
    void getDoc(doc(db, 'shared_documents', 'questionnaire')).then(snapshot => {
      const saved = snapshot.data()?.doc as QBank | undefined
      if (saved?.modules?.length) { setBank(saved); setSource('saved') } else if (bundled) { setBank(bundled); setSource('bundled') }
    }).catch(() => { if (bundled) { setBank(bundled); setSource('bundled') } })
  }, [loadResponses])
  return (
    <div className="cset-section">
      <div className="cset-head"><h2>Questionnaire</h2><p className="hr-muted">Share the client questionnaire, read the answers, export them and edit the questions.</p></div>
      <nav className="cset-nav" aria-label="Questionnaire" style={{ flexDirection: 'row', padding: '8px 16px', position: 'static', flexWrap: 'wrap' }}>
        {([['share', 'Share'], ['responses', 'Responses'], ['questions', 'Questions']] as [Tab, string][]).map(([id, label]) => <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{label}</button>)}
      </nav>
      <div className="cset-body">
        {!bank.modules.length && tab !== 'responses' && <p className="hr-muted">The question bank isn't available yet (no saved copy and no bundled questions.json).</p>}
        {tab === 'share' && <SharePanel bank={bank} notify={notify} />}
        {tab === 'responses' && <ResponsesPanel bank={bank} responses={responses} error={loadError} reload={loadResponses} notify={notify} />}
        {tab === 'questions' && bank.modules.length > 0 && <QuestionEditor bank={bank} source={source} answeredIds={answeredIdsOf(responses ?? [])} onSaved={saved => { setBank(saved); setSource('saved') }} notify={notify} />}
      </div>
    </div>
  )
}

function CopyLink({ url, notify }: { url: string; notify: (m: string) => void }) {
  return (
    <div className="cset-row">
      <input readOnly value={url} aria-label="Link" onFocus={event => event.currentTarget.select()} />
      <button className="btn" onClick={() => { void navigator.clipboard.writeText(url).then(() => notify('Link copied'), () => notify("Couldn't copy, select the link and copy it")) }}>Copy</button>
    </div>
  )
}

function SharePanel({ bank, notify }: { bank: QBank; notify: (m: string) => void }) {
  return (
    <>
      <div><h3>Whole questionnaire</h3><CopyLink url={SITE_URL} notify={notify} /></div>
      {bank.modules.map(module => (
        <div key={module.id}>
          <h3>{module.title}</h3>
          <p className="hr-muted">Who should fill it: {module.who || 'not set'}{module.minutes ? ` · about ${module.minutes} minutes` : ''}</p>
          <CopyLink url={moduleLink(module.id)} notify={notify} />
        </div>
      ))}
    </>
  )
}

function ResponsesPanel({ bank, responses, error, reload, notify }: { bank: QBank; responses: QResponse[] | null; error: string; reload: () => Promise<void>; notify: (m: string) => void }) {
  const [moduleId, setModuleId] = useState('')
  const [status, setStatus] = useState('')
  const [openId, setOpenId] = useState('')
  const modules = useMemo(() => new Map(bank.modules.map(module => [module.id, module])), [bank])
  const rows = useMemo(() => (responses ?? [])
    .filter(row => (!moduleId || row.moduleId === moduleId) && (!status || row.status === status))
    .sort((a, b) => (toDate(b.updated)?.getTime() ?? 0) - (toDate(a.updated)?.getTime() ?? 0)), [responses, moduleId, status])
  const opened = (responses ?? []).find(row => row.id === openId)
  if (opened) return <ResponseDetail response={opened} bank={bank} onBack={() => setOpenId('')} reload={reload} notify={notify} />
  return (
    <>
      <div className="cset-row">
        <select aria-label="Module" value={moduleId} onChange={event => setModuleId(event.target.value)}>
          <option value="">All modules</option>
          {bank.modules.map(module => <option key={module.id} value={module.id}>{module.title}</option>)}
        </select>
        <select aria-label="Status" value={status} onChange={event => setStatus(event.target.value)}>
          <option value="">Any status</option><option value="draft">Draft</option><option value="submitted">Submitted</option>
        </select>
        <button className="btn" onClick={() => void reload()}>Refresh</button>
        <button className="btn" disabled={!responses?.length} onClick={() => download('questionnaire-responses.csv', responsesToCsv(bank, rows), 'text/csv')}>Export CSV</button>
        <button className="btn" disabled={!responses?.length} onClick={() => download('questionnaire-responses.json', JSON.stringify(rows, null, 2), 'application/json')}>Export JSON</button>
      </div>
      {error && <span className="cset-error">{error}</span>}
      {responses === null ? <p className="hr-muted">Loading…</p> : !rows.length ? <p className="hr-muted">No responses yet.</p> : (
        <div className="tbl-wrap" style={{ overflowX: 'auto' }}>
          <table className="tbl">
            <thead><tr><th>Module</th><th>Respondent</th><th>Status</th><th>Last saved</th><th>Answered</th></tr></thead>
            <tbody>{rows.map(row => {
              const module = modules.get(row.moduleId)
              const count = module ? answeredCount(module, row) : null
              return (
                <tr key={row.id} onClick={() => setOpenId(row.id)} style={{ cursor: 'pointer' }}>
                  <td>{module?.title ?? row.moduleId}</td>
                  <td>{row.respondent?.name || row.respondent?.email || '(no name)'}{row.locked ? ' · locked' : ''}</td>
                  <td>{row.status ?? ''}</td><td>{stamp(row.updated)}</td><td>{count ? `${count.answered} / ${count.total}` : ''}</td>
                </tr>
              )
            })}</tbody>
          </table>
        </div>
      )}
    </>
  )
}

function FileLink({ path, name }: { path: string; name: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <a href={path} onClick={event => {
      event.preventDefault()
      void getDownloadURL(ref(storage, path)).then(url => window.open(url, '_blank', 'noopener'), () => setFailed(true))
    }}>{name}{failed ? ' (could not open)' : ''}</a>
  )
}

function Answer({ question, value }: { question: QQuestion; value: unknown }) {
  if (question.type === 'table' && isAnswered(value)) {
    const columns = question.columns ?? []
    return (
      <div className="tbl-wrap" style={{ overflowX: 'auto' }}><table className="tbl">
        {columns.length > 0 && <thead><tr>{columns.map(column => <th key={column}>{column}</th>)}</tr></thead>}
        <tbody>{tableRows(question, value).map((row, index) => <tr key={index}>{row.map((cell, i) => <td key={i}>{cell}</td>)}</tr>)}</tbody>
      </table></div>
    )
  }
  const flat = flattenAnswer(question, value)
  return flat ? <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{flat}</p> : <p className="hr-muted" style={{ margin: 0 }}>No answer</p>
}

function ResponseDetail({ response, bank, onBack, reload, notify }: { response: QResponse; bank: QBank; onBack: () => void; reload: () => Promise<void>; notify: (m: string) => void }) {
  const module = bank.modules.find(item => item.id === response.moduleId)
  const lock = useSubmit()
  const toggleLock = () => void lock.submit(async () => {
    try {
      await updateDoc(doc(db, 'questionnaire_responses', response.id), { locked: !response.locked })
      logAudit('settings_saved', `questionnaire ${response.locked ? 'unlock' : 'lock'} ${response.id}`)
      await reload()
    } catch (error) {
      // Needs a Firestore rule that lets an admin update only `locked`; until it exists the write is refused.
      if ((error as { code?: string }).code === 'permission-denied') notify("Locking isn't switched on yet. It needs a Firestore rule for admins.")
      else throw error
    }
  })
  const r = response.respondent ?? {}
  return (
    <>
      <div className="cset-row">
        <button className="btn" onClick={onBack}>Back</button>
        <button className="btn" disabled={lock.busy} onClick={toggleLock}>{response.locked ? 'Unlock' : 'Lock'}</button>
        <button className="btn" onClick={() => download(`questionnaire-${response.id}.json`, JSON.stringify(response, null, 2), 'application/json')}>Export JSON</button>
      </div>
      {lock.error && <span className="cset-error">{lock.error}</span>}
      <h3>{module?.title ?? response.moduleId} · {response.status ?? ''}{response.locked ? ' · locked' : ''}</h3>
      <p className="hr-muted" style={{ margin: 0 }}>{[r.name, r.role, r.email, r.phone].filter(Boolean).join(' · ') || 'No respondent details'}<br />Saved {stamp(response.updated)}{response.submittedAt ? ` · submitted ${stamp(response.submittedAt)}` : ''}</p>
      {!module && <p className="hr-muted">This module is not in the question bank any more.</p>}
      {module?.sections.map(section => (
        <div key={section.id} className="cset-list">
          <h3>{section.title}</h3>
          {section.questions.filter(q => !q.hidden || isAnswered(response.answers?.[q.id]) || response.files?.[q.id]?.length).map(question => (
            <div key={question.id} style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
              <strong style={{ fontSize: 13 }}>{question.text}</strong>{question.hidden && <span className="chip"> hidden</span>}
              <Answer question={question} value={response.answers?.[question.id]} />
              {(response.files?.[question.id] ?? []).map(file => <div key={file.path}><FileLink path={file.path} name={file.name} /> <span className="hr-muted">{Math.max(1, Math.round(file.size / 1024))} KB</span></div>)}
            </div>
          ))}
        </div>
      ))}
    </>
  )
}

const lines = (value: string) => value.split('\n').map(line => line.trim()).filter(Boolean)

function QuestionEditor({ bank, source, answeredIds, onSaved, notify }: { bank: QBank; source: string; answeredIds: Set<string>; onSaved: (bank: QBank) => void; notify: (m: string) => void }) {
  const [draft, setDraft] = useState(bank)
  const [m, setM] = useState(0)
  const [newText, setNewText] = useState<Record<number, string>>({})
  const save = useSubmit()
  const dirty = JSON.stringify(draft) !== JSON.stringify(bank)
  const check = useMemo(() => buildSave(draft, answeredIds, auth.currentUser?.email ?? '', Date.now()), [draft, answeredIds])
  const module = draft.modules[Math.min(m, draft.modules.length - 1)]
  const mi = draft.modules.indexOf(module)
  const setModule = (change: Partial<typeof module>) => setDraft(current => ({ ...current, modules: current.modules.map((item, i) => (i === mi ? { ...item, ...change } : item)) }))
  const setSectionTitle = (si: number, title: string) => setDraft(current => ({ ...current, modules: current.modules.map((item, i) => (i === mi ? { ...item, sections: item.sections.map((s, j) => (j === si ? { ...s, title } : s)) } : item)) }))
  const commit = () => {
    if (!check.payload) return
    const payload = check.payload
    void save.submit(async () => {
      await setDoc(doc(db, 'shared_documents', 'questionnaire'), payload)
      logAudit('settings_saved', 'questionnaire questions')
      onSaved(payload.doc)
      notify('Questions saved')
    })
  }
  return (
    <>
      <p className="hr-muted" style={{ margin: 0 }}>Showing the {source === 'saved' ? 'saved' : 'bundled'} questions. Hide a question instead of deleting it; ids never change.</p>
      <label className="cset-field"><span>Module</span>
        <select value={mi} onChange={event => setM(Number(event.target.value))}>{draft.modules.map((item, i) => <option key={item.id} value={i}>{item.title}</option>)}</select>
      </label>
      <div className="cset-grid">
        <label><span>Module title</span><input value={module.title} onChange={event => setModule({ title: event.target.value })} /></label>
        <label><span>Who should fill it</span><input value={module.who ?? ''} onChange={event => setModule({ who: event.target.value })} /></label>
        <label><span>Introduction</span><input value={module.intro ?? ''} onChange={event => setModule({ intro: event.target.value })} /></label>
      </div>
      {module.sections.map((section, si) => (
        <div key={section.id} className="cset-list">
          <label className="cset-field" style={{ maxWidth: 'none' }}><span>Section title</span><input value={section.title} onChange={event => setSectionTitle(si, event.target.value)} /></label>
          {section.questions.map((q, qi) => {
            const at = { module: mi, section: si, question: qi }
            const edit = (change: Partial<QQuestion>) => setDraft(current => updateQuestion(current, at, change))
            return (
              <details key={q.id} className="panel" style={{ marginBottom: 6, opacity: q.hidden ? 0.6 : 1 }}>
                <summary style={{ cursor: 'pointer' }}>{q.text || q.id}{q.hidden ? ' (hidden)' : ''}</summary>
                <div className="cset-list" style={{ marginTop: 8 }}>
                  <span className="hr-muted">{q.id}</span>
                  <label className="cset-field" style={{ maxWidth: 'none' }}><span>Question</span><input value={q.text} onChange={event => edit({ text: event.target.value })} /></label>
                  <label className="cset-field" style={{ maxWidth: 'none' }}><span>Help text</span><input value={q.help ?? ''} onChange={event => edit({ help: event.target.value })} /></label>
                  <label className="cset-field"><span>Type</span>
                    <select value={q.type} onChange={event => edit({ type: event.target.value as QQuestion['type'] })}>{Q_TYPES.map(type => <option key={type}>{type}</option>)}</select>
                  </label>
                  {(q.type === 'single' || q.type === 'multi') && (
                    <label className="cset-field" style={{ maxWidth: 'none' }}><span>Options, one per line</span>
                      <textarea rows={4} defaultValue={(q.options ?? []).join('\n')} onBlur={event => edit({ options: lines(event.target.value) })} />
                    </label>
                  )}
                  {q.type === 'table' && (
                    <label className="cset-field" style={{ maxWidth: 'none' }}><span>Columns, one per line</span>
                      <textarea rows={3} defaultValue={(q.columns ?? []).join('\n')} onBlur={event => edit({ columns: lines(event.target.value) })} />
                    </label>
                  )}
                  <div className="cset-row">
                    {(['other', 'required', 'upload', 'hidden'] as const).map(flag => (
                      <label key={flag} className="cset-row"><input type="checkbox" checked={!!q[flag]} onChange={event => edit({ [flag]: event.target.checked })} />{{ other: 'Other option', required: 'Required', upload: 'Allow file upload', hidden: 'Hidden' }[flag]}</label>
                    ))}
                  </div>
                  {q.upload && <label className="cset-field" style={{ maxWidth: 'none' }}><span>Upload hint</span><input value={q.uploadHint ?? ''} onChange={event => edit({ uploadHint: event.target.value })} /></label>}
                  <div className="cset-row">
                    <button className="btn" disabled={qi === 0} onClick={() => setDraft(current => moveQuestion(current, at, -1))}>Move up</button>
                    <button className="btn" disabled={qi === section.questions.length - 1} onClick={() => setDraft(current => moveQuestion(current, at, 1))}>Move down</button>
                  </div>
                </div>
              </details>
            )
          })}
          <div className="cset-row">
            <input placeholder="New question" aria-label="New question" value={newText[si] ?? ''} onChange={event => setNewText(current => ({ ...current, [si]: event.target.value }))} />
            <button className="btn" disabled={!(newText[si] ?? '').trim()} onClick={() => { setDraft(current => addQuestion(current, { module: mi, section: si }, newText[si])); setNewText(current => ({ ...current, [si]: '' })) }}>Add question</button>
          </div>
        </div>
      ))}
      <div className="cset-actions">
        {check.errors.slice(0, 3).map(error => <span className="cset-error" key={error}>{error}</span>)}
        {save.error && <span className="cset-error">{save.error}</span>}
        <button className="btn" disabled={!dirty} onClick={() => setDraft(bank)}>Discard changes</button>
        <button className="btn pri" disabled={!dirty || check.errors.length > 0 || save.busy} onClick={commit}>Save questions</button>
      </div>
      <p className="hr-muted" style={{ margin: 0 }}>{visibleQuestions(module).length} questions shown in this module.</p>
    </>
  )
}
