import { useEffect, useRef, useState } from 'react'
import { useCrm } from './context'
import { useCrmSettings } from './crmSettings'
import { TICK_MARKS, countdownText, friendlySendError, isWindowOpen, newNonce, pickableTemplates, sendWhatsApp, tickState, useApprovalStatuses, useWaMessages, windowRemainingMs } from './waClient'

const MAX_TEXT = 4096
const when = (at: number) => (at ? new Date(at).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: true }) : '')

// Props: the lead row and whether the viewer may send on it (own lead, or admin/manager).
export type WhatsAppThreadProps = { lead: Record<string, unknown>; canSend: boolean }

export function WhatsAppThread({ lead, canSend }: WhatsAppThreadProps) {
  const { templates } = useCrm()
  const settings = useCrmSettings()
  const leadId = String(lead.id ?? '')
  const messages = useWaMessages(leadId, settings.whatsapp.enabled)
  const statuses = useApprovalStatuses(settings.whatsapp.enabled)
  const [now, setNow] = useState(() => Date.now())
  const [text, setText] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const inFlight = useRef(false)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  if (!settings.whatsapp.enabled) return <div className="panel"><h3>WhatsApp</h3><p className="muted">WhatsApp is switched off</p></div>

  const open = isWindowOpen(lead.waLastInboundAt, now)
  const optedOut = lead.waOptOut === true || lead.waOptOut === 'true'
  const options = pickableTemplates(templates, statuses)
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
      {optedOut && <p className="err" role="alert">This lead has opted out of WhatsApp messages.</p>}
      <div style={{ maxHeight: 320, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
        {messages.length === 0 && <p className="muted">No WhatsApp messages yet.</p>}
        {messages.map(message => {
          const tick = tickState(message.direction, message.status)
          return (
            <div key={message.id} style={{ alignSelf: message.direction === 'out' ? 'flex-end' : 'flex-start', maxWidth: '80%', border: '1px solid var(--line)', borderRadius: 8, padding: '6px 10px' }}>
              <div style={{ whiteSpace: 'pre-wrap' }}>{message.text}</div>
              <small className="muted" aria-label={message.direction === 'in' ? 'Received' : `Status: ${tick}`}>
                {message.direction === 'in' ? 'Received' : 'Sent'} {when(message.at)}
                {message.direction === 'out' && <span style={{ marginLeft: 6, color: tick === 'read' ? '#2563eb' : tick === 'failed' ? '#b91c1c' : undefined }}>{TICK_MARKS[tick]}</span>}
              </small>
              {tick === 'failed' && <small className="err" style={{ display: 'block' }}>Failed{message.error ? `: ${message.error}` : ''}</small>}
            </div>
          )
        })}
      </div>
      {canSend && !optedOut && (
        <div>
          <small className="muted">{countdownText(windowRemainingMs(lead.waLastInboundAt, now))}</small>
          {open ? (
            <textarea className="in" rows={3} maxLength={MAX_TEXT} value={text} onChange={event => setText(event.target.value)} aria-label="WhatsApp reply" placeholder="Type a reply" style={{ width: '100%' }} />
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
