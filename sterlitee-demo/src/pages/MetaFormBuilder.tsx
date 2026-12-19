import { useState } from 'react'
import { ArrowDown, ArrowUp, Trash2, X } from 'lucide-react'
import {
  LOCALES, MAX_LINK_TEXT, moveQuestion, newQuestion, setQuestionLabel, validateDraft, type FormDefaults, type FormDraft, type QuestionDraft,
} from '../crm/metaFormsClient'

export type MetaFormBuilderProps = {
  title: string
  initial: FormDraft
  defaults: FormDefaults
  editing: boolean
  busy: boolean
  error: string
  onSubmit: (draft: FormDraft) => void
  onClose: () => void
}

export function MetaFormBuilder({ title, initial, defaults, editing, busy, error, onSubmit, onClose }: MetaFormBuilderProps) {
  const [draft, setDraft] = useState(initial)
  const allowedPrefill = [...new Set([...defaults.allowedPrefill, 'PHONE'])]
  const problems = validateDraft(draft, defaults.waOptIn.key, allowedPrefill)
  const set = (changes: Partial<FormDraft>) => setDraft({ ...draft, ...changes })
  const setQuestion = (id: number, next: QuestionDraft) => set({ questions: draft.questions.map(question => (question.id === id ? next : question)) })
  const unused = allowedPrefill.filter(type => !draft.questions.some(question => question.type === type))
  return (
    <div className="ov" onMouseDown={busy ? undefined : onClose}>
      <div className="modal wide" role="dialog" aria-label={title} onMouseDown={event => event.stopPropagation()}>
        <div className="mo-h">{title}<button className="ico" aria-label="Close" disabled={busy} onClick={onClose}><X size={16} /></button></div>
        <div className="mo-b">
          <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
            <label className="in"><span>Form name</span><input autoFocus maxLength={200} value={draft.name} onChange={event => set({ name: event.target.value })} /></label>
            <label className="in"><span>Language</span>
              <select value={draft.locale} onChange={event => set({ locale: event.target.value })}>{LOCALES.map(locale => <option key={locale} value={locale}>{locale}</option>)}</select>
            </label>
            <div>
              <h4>Questions</h4>
              {editing && <p className="hr-muted">Answer options of existing custom questions are not shown here. If you change the questions, those options are reset.</p>}
              {draft.questions.map((question, index) => (
                <div key={question.id} className="cset-grid" style={{ alignItems: 'end' }}>
                  {question.type === 'CUSTOM' ? (
                    <>
                      <label className="in"><span>Custom question</span><input value={question.label} onChange={event => setQuestion(question.id, setQuestionLabel(question, event.target.value, draft.questions.filter(item => item.id !== question.id).map(item => item.key)))} /></label>
                      <label className="in"><span>Key</span><input value={question.key} onChange={event => setQuestion(question.id, { ...question, key: event.target.value.toLowerCase(), keyTouched: true })} /></label>
                      <label className="in"><span>Answer options (comma separated, optional)</span><input value={question.optionsText} onChange={event => setQuestion(question.id, { ...question, optionsText: event.target.value })} /></label>
                    </>
                  ) : <div><b>{question.type}</b></div>}
                  <div>
                    <button className="ico" aria-label={`Move question ${index + 1} up`} disabled={index === 0} onClick={() => set({ questions: moveQuestion(draft.questions, index, -1) })}><ArrowUp size={14} /></button>
                    <button className="ico" aria-label={`Move question ${index + 1} down`} disabled={index === draft.questions.length - 1} onClick={() => set({ questions: moveQuestion(draft.questions, index, 1) })}><ArrowDown size={14} /></button>
                    <button className="ico" aria-label={`Remove question ${index + 1}`} onClick={() => set({ questions: draft.questions.filter(item => item.id !== question.id) })}><Trash2 size={14} /></button>
                  </div>
                </div>
              ))}
              <div className="acts">
                {unused.map(type => <button key={type} className="btn" onClick={() => set({ questions: [...draft.questions, newQuestion(type)] })}>Add {type}</button>)}
                <button className="btn" onClick={() => set({ questions: [...draft.questions, newQuestion('CUSTOM')] })}>Add custom question</button>
              </div>
            </div>
            <label className="in"><span>Privacy policy link</span><input type="url" value={draft.privacyUrl} onChange={event => set({ privacyUrl: event.target.value })} /></label>
            <label className="in"><span>Privacy link text (up to {MAX_LINK_TEXT} characters)</span><input value={draft.privacyLinkText} onChange={event => set({ privacyLinkText: event.target.value })} /></label>
            <label className="hr-check"><input type="checkbox" checked={draft.waOptIn.enabled} onChange={event => set({ waOptIn: { ...draft.waOptIn, enabled: event.target.checked } })} />Ask for WhatsApp opt-in</label>
            {draft.waOptIn.enabled && (
              <>
                <label className="in"><span>Opt-in text</span><input maxLength={200} value={draft.waOptIn.text} onChange={event => set({ waOptIn: { ...draft.waOptIn, text: event.target.value } })} /></label>
                <label className="hr-check"><input type="checkbox" checked={draft.waOptIn.required} onChange={event => set({ waOptIn: { ...draft.waOptIn, required: event.target.checked } })} />Opt-in is required to submit</label>
              </>
            )}
            <h4>Thank-you page</h4>
            <label className="in"><span>Title</span><input value={draft.thankYou.title} onChange={event => set({ thankYou: { ...draft.thankYou, title: event.target.value } })} /></label>
            <label className="in"><span>Message</span><textarea rows={2} value={draft.thankYou.body} onChange={event => set({ thankYou: { ...draft.thankYou, body: event.target.value } })} /></label>
            <label className="in"><span>Button text</span><input value={draft.thankYou.buttonText} onChange={event => set({ thankYou: { ...draft.thankYou, buttonText: event.target.value } })} /></label>
            <label className="in"><span>Website link</span><input type="url" value={draft.thankYou.websiteUrl} onChange={event => set({ thankYou: { ...draft.thankYou, websiteUrl: event.target.value } })} /></label>
          </fieldset>
          {problems.map(problem => <em key={problem} className="err" role="alert">{problem}</em>)}
          {error && <em className="err" role="alert">{error}</em>}
        </div>
        <div className="mo-f">
          <button className="btn" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn pri" disabled={busy || problems.length > 0} onClick={() => { if (editing && !window.confirm('Save as a new form and archive the old one? Ads using the old form stop collecting leads.')) return; onSubmit(draft) }}>{busy ? 'Working…' : editing ? 'Save as new form and archive old' : 'Create form'}</button>
        </div>
      </div>
    </div>
  )
}
