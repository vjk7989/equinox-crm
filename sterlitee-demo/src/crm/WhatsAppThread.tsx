import { ownNumbers, usePhoneMasked } from './mask'
import { useEffect, useRef, useState } from 'react'
import { useCrm } from './context'
import { EmptyState } from '../ui/EmptyState'
import '../styles/pages.css'
import { useCrmSettings } from './crmSettings'
import { canOpenMarketing } from '../auth/roles'
import { TICK_MARKS, botState, canResumeBot, countdownText, friendlyResumeError, resumeBot, friendlySendError, isWindowOpen, newNonce, pickableTemplates, sendWhatsApp, tickState, useApprovalStatuses, useWaMessages, windowRemainingMs } from './waClient'

const MAX_TEXT = 4096
const when = (at: number) => (at ? new Date(at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }) : '')

// Props: the lead row and whether the viewer may send on it (own lead, or admin/manager).
export type WhatsAppThreadProps = { lead: Record<string, unknown>; canSend: boolean }

export function WhatsAppThread({ lead, canSend }: WhatsAppThreadProps) {
  const own = ownNumbers(usePhoneMasked(), lead.phone, lead.altPhone, lead.cpPhone)
  const { templates, role, user } = useCrm()
  const settings = useCrmSettings()
  const leadId = String(lead.id ?? '')
  const messages = useWaMessages(leadId, settings.whatsapp.enabled)
  const statuses = useApprovalStatuses(settings.whatsapp.enabled)
  const [now, setNow] = useState(() => Date.now())
  const [text, setText] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [resuming, setResuming] = useState(false)
  const [resumeError, setResumeError] = useState('')
  const [resumeUnavailable, setResumeUnavailable] = useState(false)
  const inFlight = useRef(false)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  if (!settings.whatsapp.enabled) return <div className="panel"><h3>WhatsApp</h3><p className="muted">WhatsApp is switched off</p></div>

  const open = isWindowOpen(lead.waLastInboundAt, now)
  const optedOut = lead.waOptOut === true || lead.waOptOut === 'true'
  const options = pickableTemplates(templates, statuses)
  const bot = botState(settings.waBot, lead, now)
  const mayResume = canResumeBot(canOpenMarketing(role, settings.permissions), lead.execEmail, user.email)
  const resume = async () => {
    setResuming(true)
    setResumeError('')
    try { await resumeBot(leadId) } catch (failure) {
      const { message, unavailable } = friendlyResumeError(failure)
      setResumeError(message)
      setResumeUnavailable(unavailable)
    } finally { setResuming(false) }
  }
  const submit = async () => {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError('')
    try {
      await sendWhatsApp(open ? { leadId, text: text.trim(), nonce: newNonce() } : { leadId, templateId, nonce: newNonce() })
      setText('')
      setTemplateId('')
    } catch (failure) {
      setError(friendlySendError(failure))
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  return (
    <div className="panel">
      <h3>WhatsApp</h3>
      <p className="muted" aria-label="Bot status">
        {bot.kind === 'active' && 'Bot active'}
        {bot.kind === 'off' && 'Bot off'}
        {bot.kind === 'paused' && `Bot paused until ${when(bot.until)}`}
        {bot.kind === 'paused' && mayResume && <button type="button" className="btn wa-resume" disabled={resuming || resumeUnavailable} onClick={() => void resume()}>{resuming ? 'Resuming…' : 'Resume bot'}</button>}
      </p>
      {resumeError && <em className="err" role="alert">{resumeError}</em>}
      {optedOut && <p className="err" role="alert">This lead has opted out of WhatsApp messages.</p>}
      <div className="wa-thread-log">
        {messages.length === 0 && <EmptyState message={canSend && !optedOut ? 'No WhatsApp messages yet. Send the first message below.' : 'No WhatsApp messages yet. Messages will appear here once this lead is contacted.'} />}
        {messages.map(message => {
          const tick = tickState(message.direction, message.status)
          return (
            <div key={message.id} className={`wa-msg ${message.direction === 'out' ? 'out' : 'in'}`}>
              {message.bot && <span className="chip c-gray">Bot</span>}
              <div className="wa-msg-text">{own.hide(message.text ?? '')}</div>
              <small className="muted" aria-label={message.direction === 'in' ? 'Received' : `Status: ${tick}`}>
                {message.direction === 'in' ? 'Received' : 'Sent'} {when(message.at)}
                {message.direction === 'out' && <span className={`wa-tick ${tick}`}>{TICK_MARKS[tick]}</span>}
              </small>
              {tick === 'failed' && <small className="err wa-sub">Failed{message.error ? `: ${message.error}` : ''}</small>}
            </div>
          )
        })}
      </div>
      {canSend && !optedOut && (
        <div>
          <small className="muted">{countdownText(windowRemainingMs(lead.waLastInboundAt, now))}</small>
          {open ? (
            <textarea className="in wa-reply" rows={3} maxLength={MAX_TEXT} value={text} onChange={event => setText(event.target.value)} aria-label="WhatsApp reply" placeholder="Type a reply" />
          ) : (
            <label className="in"><span>Send an approved template</span>
              <select value={templateId} onChange={event => setTemplateId(event.target.value)}>
                <option value="">Choose a template</option>
                {options.map(template => <option key={template.id} value={template.id}>{template.name}</option>)}
              </select>
            </label>
          )}
          {error && <em className="err">{error}</em>}
          <button type="button" className="btn pri" disabled={busy || (open ? !text.trim() : !templateId)} onClick={() => void submit()}>{busy ? 'Sending…' : 'Send'}</button>
        </div>
      )}
    </div>
  )
}
