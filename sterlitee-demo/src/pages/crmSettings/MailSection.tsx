import { useEffect, useState } from 'react'
import { httpsCallable } from 'firebase/functions'
import { functions } from '../../firebase'
import { DEFAULT_MAIL, isEmail, MAIL_DOMAIN, sanitizeMail, type MailSettings } from '../../../functions/src/mailSettings'
import { SectionFrame, useDraft, type SectionProps } from './section'

const DELEGATION = 'Delegation not authorised (add gmail.send scope)'
const call = <TResult,>(data: Record<string, unknown>) => httpsCallable<Record<string, unknown>, TResult>(functions, 'mailTest')(data).then(result => result.data)

export function mailProblems(draft: MailSettings): string[] {
  const errors: string[] = []
  if (!isEmail(draft.sender) || !draft.sender.toLowerCase().endsWith(`@${MAIL_DOMAIN}`)) errors.push(`The sender must be an @${MAIL_DOMAIN} address.`)
  if (!draft.senderName.trim()) errors.push('Enter the sender name.')
  if (draft.replyTo && !isEmail(draft.replyTo)) errors.push('The reply-to address is not valid.')
  if (!Number.isInteger(draft.dailyCap) || draft.dailyCap < 1 || draft.dailyCap > 1900) errors.push('Daily cap must be between 1 and 1900.')
  if (!Number.isInteger(draft.perLeadMarketingPerWeek) || draft.perLeadMarketingPerWeek < 0 || draft.perLeadMarketingPerWeek > 14) errors.push('Marketing emails per lead per week must be between 0 and 14.')
  return errors
}

// The server already words delegation failures; anything else stays generic so no detail leaks.
export function friendlyMailError(error: unknown): string {
  const { code = '', message = '' } = (error ?? {}) as { code?: string; message?: string }
  if (/delegation/i.test(message)) return DELEGATION
  if (/permission-denied/.test(code)) return 'Only admins can send a test email.'
  return 'Could not send the test email. Try again in a moment.'
}

const num = (value: string) => (value === '' ? NaN : Math.round(Number(value)))

export function MailSection({ settings, save, notify, people = [], isAdmin = false }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.mail)
  const set = (changes: Partial<MailSettings>) => setDraft({ ...draft, ...changes })
  const [busy, setBusy] = useState(false)
  const [usage, setUsage] = useState<{ sentToday: number; dailyCap: number } | null>(null)
  const readOnly = !isAdmin
  useEffect(() => {
    if (!isAdmin) return
    let live = true
    call<{ sentToday: number; dailyCap: number }>({ action: 'status' }).then(data => live && setUsage(data), () => undefined)
    return () => { live = false }
  }, [isAdmin])
  const staff = [...new Set(people.map(person => person.email).filter(email => email.endsWith(`@${MAIL_DOMAIN}`)))]
  const commit = () => {
    if (readOnly) return
    save(current => ({ ...current, mail: sanitizeMail(draft) }))
    notify('Saved')
  }
  const sendTest = async () => {
    setBusy(true)
    try {
      const { sentTo } = await call<{ sentTo: string }>({ action: 'send' })
      notify(`Test email sent to ${sentTo}`)
    } catch (error) { notify(friendlyMailError(error)) } finally { setBusy(false) }
  }
  return (
    <SectionFrame title="Email" hint={readOnly ? 'Read only. Only admins can change email settings.' : `Emails go out through Google Workspace from an @${MAIL_DOMAIN} address.`} dirty={dirty && !readOnly} errors={mailProblems(draft)} onSave={commit} onReset={() => { if (!readOnly) setDraft(DEFAULT_MAIL) }}>
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
        <div className="cset-grid">
          <label className="hr-check"><input type="checkbox" checked={draft.enabled} onChange={event => set({ enabled: event.target.checked })} />Send emails</label>
          <label>Sender address
            <input list="mail-senders" type="email" value={draft.sender} onChange={event => set({ sender: event.target.value.trim().toLowerCase() })} />
            <datalist id="mail-senders">{staff.map(email => <option key={email} value={email} />)}</datalist>
          </label>
          <label>Sender name<input value={draft.senderName} maxLength={80} onChange={event => set({ senderName: event.target.value })} /></label>
          <label>Reply-to (optional)<input type="email" value={draft.replyTo} onChange={event => set({ replyTo: event.target.value.trim() })} /></label>
        </div>
        <div>
          <h3>Limits</h3>
          <div className="cset-grid">
            <label>Daily cap (emails per day)<input type="number" inputMode="numeric" min={1} max={1900} value={Number.isFinite(draft.dailyCap) ? draft.dailyCap : ''} onChange={event => set({ dailyCap: num(event.target.value) })} /></label>
            <label>Marketing emails per lead per week<input type="number" inputMode="numeric" min={0} max={14} value={Number.isFinite(draft.perLeadMarketingPerWeek) ? draft.perLeadMarketingPerWeek : ''} onChange={event => set({ perLeadMarketingPerWeek: num(event.target.value) })} /></label>
          </div>
          {usage && <p className="hr-muted">Sent today: {usage.sentToday} of {usage.dailyCap}.</p>}
        </div>
        <div>
          <h3>Footer</h3>
          <label className="cset-field" style={{ maxWidth: 'none' }}>Footer text added to every email
            <textarea rows={3} value={draft.footerHtml} maxLength={2000} onChange={event => set({ footerHtml: event.target.value })} />
          </label>
          <label className="cset-field">Unsubscribe link text<input value={draft.unsubscribeText} maxLength={60} onChange={event => set({ unsubscribeText: event.target.value })} /></label>
        </div>
        {isAdmin && <div>
          <button type="button" className="btn" disabled={busy || dirty} onClick={() => void sendTest()}>{busy ? 'Sending…' : 'Send test to me'}</button>
          {dirty && <p className="hr-muted">Save your changes first. The test uses the saved settings.</p>}
        </div>}
      </fieldset>
    </SectionFrame>
  )
}
