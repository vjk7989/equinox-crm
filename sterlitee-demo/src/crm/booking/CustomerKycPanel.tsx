import { NameText } from '../mask'
import { useState } from 'react'
import { Banner } from '../../ui/Banner'
import { Badge } from '../../ui/Badge'
import { Button } from '../../ui/Button'
import { Dialog } from '../../ui/Dialog'
import { EmptyState } from '../../ui/EmptyState'
import { Field } from '../../ui/Field'
import { Panel } from '../../ui/Panel'
import { Select } from '../../ui/Select'
import { activeItems } from '../../../functions/src/crm/listsLib'
import { kycWarning, requiredDocs, validateWaiver, type KycEntry } from '../../../functions/src/crm/kycLib'
import { mayDo, uploadKyc } from '../receivablesClient'
import { logReveal, maskPhone, usePhoneMasked } from '../mask'
import { updateApplicants, verifyKyc, waiveKyc, type BookingCall, type BookingPanelProps } from './bookingClient'

export type CustomerKycPanelProps = BookingPanelProps

type Applicant = { rowKey?: number; applicantId?: string; name: string; phone: string; email: string; pan: string; address: string; buyerType: string }
const MAX_APPLICANTS = 4
const blank = (): Applicant => ({ name: '', phone: '', email: '', pan: '', address: '', buyerType: '' })
const FIELDS: { key: 'name' | 'phone' | 'email' | 'pan' | 'address'; label: string }[] = [
  { key: 'name', label: 'Name' }, { key: 'phone', label: 'Phone' }, { key: 'email', label: 'Email' }, { key: 'pan', label: 'PAN' }, { key: 'address', label: 'Address' },
]
const TONE: Record<string, 'good' | 'warn' | 'info' | 'mute'> = { verified: 'good', waived: 'info', uploaded: 'warn' }

function Contact({ applicant }: { applicant: Applicant }) {
  const masked = usePhoneMasked()
  return [masked ? maskPhone(applicant.phone) : applicant.phone, applicant.email, applicant.pan].filter(Boolean).join(' · ')
}

// The number the form opened with stays read only behind the mask, so the mask can never be saved over it.
export function PhoneField({ label, value, record, onChange }: { label: string; value: string; record: string; onChange: (value: string) => void }) {
  const masked = usePhoneMasked()
  const [opened] = useState(value)
  const [revealed, setRevealed] = useState(false)
  const hidden = masked && !revealed && value !== '' && value === opened
  return (
    <div>
      <Field label={label}><input value={hidden ? maskPhone(value) : value} readOnly={hidden} onChange={event => onChange(event.target.value)} /></Field>
      {hidden && <Button size="sm" onClick={() => { setRevealed(true); logReveal(record) }}>Reveal</Button>}
    </div>
  )
}

export function CustomerKycPanel({ booking, customer, settings, role: person }: CustomerKycPanelProps) {
  const role = person.id
  const [editing, setEditing] = useState<Applicant[] | null>(null)
  const [waiving, setWaiving] = useState<{ applicant: number; docId: string } | null>(null)
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const applicants = (customer?.applicants ?? []) as Applicant[]
  const docs = activeItems(settings.lists.kycDocs)
  const buyerTypes = activeItems(settings.lists.buyerTypes)
  const warning = kycWarning(customer, { kycDocs: docs })
  const canEdit = mayDo(role, 'confirm', settings.bookings) || role === 'executive'
  // The server lets the KYC role or the owning executive upload.
  const canUpload = mayDo(role, 'kycVerify', settings.bookings) || role === 'executive'
  const canVerify = mayDo(role, 'kycVerify', settings.bookings)
  const bookingId = String(booking.id)

  const act = async (key: string, run: () => Promise<BookingCall<unknown>>) => {
    setBusy(key)
    setError('')
    const result = await run()
    setBusy('')
    if (!result.ok) setError(result.error)
    return result.ok
  }
  const save = async () => {
    if (!editing) return
    if (await act('save', () => updateApplicants(bookingId, editing.map(({ rowKey: _, ...item }) => item)))) setEditing(null)
  }
  const waive = async () => {
    const check = validateWaiver(reason)
    if (!check.ok) { setError(check.error); return }
    if (waiving && await act('waive', () => waiveKyc(bookingId, waiving.applicant, waiving.docId, check.reason))) { setWaiving(null); setReason('') }
  }
  const change = (index: number, key: keyof Applicant, value: string) => setEditing(list => (list ?? []).map((item, at) => (at === index ? { ...item, [key]: value } : item)))

  return (
    <Panel title="Customer and KYC" actions={canEdit && <Button size="sm" onClick={() => { setError(''); setEditing(applicants.length ? applicants.map((item, rowKey) => ({ ...blank(), ...item, rowKey })) : [blank()]) }}>Edit applicants</Button>}>
      {warning.missing.length > 0 && (
        <Banner tone="warn">
          KYC is incomplete. Booking can still go ahead.
          <ul>{warning.missing.map(item => <li key={`${item.applicant}-${item.docId}`}><NameText value={item.name} />: {item.label}</li>)}</ul>
        </Banner>
      )}
      {error && !editing && !waiving && <Banner tone="bad">{error}</Banner>}
      {!applicants.length && <EmptyState message="No applicants yet." />}
      {applicants.map((applicant, index) => {
        const entries: Record<string, KycEntry & { path?: string }> = customer?.kyc[String(index)] ?? {}
        const required = new Set(requiredDocs(applicant.buyerType, docs).map(item => item.id))
        return (
          <Panel key={applicant.applicantId ?? index} title={<NameText value={`${index === 0 ? 'Primary applicant' : `Co-applicant ${index}`}: ${applicant.name || 'Unnamed'}`} />}>
            <p><Contact applicant={applicant} /></p>
            <div className="dl-cards">
              {docs.map(item => {
                const entry = entries[item.id]
                const status = entry?.status ?? 'missing'
                const key = `${index}-${item.id}`
                return (
                  <div key={item.id} className="card">
                    <div className="dl-title">{item.label}{required.has(item.id) ? ' *' : ''}</div>
                    <div className="dl-field"><span>Status</span><Badge tone={TONE[status] ?? 'mute'}>{status}</Badge></div>
                    {canUpload && (
                      <label className="btn ds-btn ds-sm">
                        {busy === key ? 'Uploading…' : entry?.path ? 'Replace file' : 'Upload file'}
                        <input type="file" accept="application/pdf,image/jpeg,image/png" className="ds-sr-only" disabled={busy === key}
                          onChange={async event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) await act(key, () => uploadKyc(bookingId, index, item.id, file)) }} />
                      </label>
                    )}
                    {canVerify && entry?.path && status === 'uploaded' && <Button size="sm" busy={busy === `v${key}`} onClick={() => act(`v${key}`, () => verifyKyc(bookingId, index, item.id))}>Verify</Button>}
                    {canVerify && status !== 'verified' && status !== 'waived' && <Button size="sm" variant="link" onClick={() => { setError(''); setReason(''); setWaiving({ applicant: index, docId: item.id }) }}>Waive</Button>}
                  </div>
                )
              })}
            </div>
          </Panel>
        )
      })}
      {editing && (
        <Dialog title="Edit applicants" size="wide" onClose={() => setEditing(null)} busy={busy === 'save'}
          footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy === 'save'} onClick={save}>Save</Button></>}>
          {error && <Banner tone="bad">{error}</Banner>}
          {editing.map((item, index) => (
            <Panel key={item.rowKey ?? index} title={index === 0 ? 'Primary applicant' : `Co-applicant ${index}`}
              actions={index > 0 && <Button size="sm" variant="link" onClick={() => setEditing(list => (list ?? []).filter((_, at) => at !== index))}>Remove</Button>}>
              {FIELDS.map(({ key, label }) => key === 'phone'
                ? <PhoneField key={key} label={label} value={item.phone} record={`bookings ${bookingId}`} onChange={value => change(index, key, value)} />
                : <Field key={key} label={label} required={key === 'name'}><input value={item[key]} onChange={event => change(index, key, event.target.value)} /></Field>)}
              <Select label="Buyer type" value={item.buyerType} onChange={value => change(index, 'buyerType', value)} options={[{ value: '', label: 'Not set' }, ...buyerTypes.map(type => ({ value: type.id, label: type.label }))]} />
            </Panel>
          ))}
          {editing.length < MAX_APPLICANTS && <Button size="sm" onClick={() => setEditing(list => [...(list ?? []), { ...blank(), rowKey: Math.max(-1, ...(list ?? []).map(item => item.rowKey ?? -1)) + 1 }])}>Add co-applicant</Button>}
        </Dialog>
      )}
      {waiving && (
        <Dialog title="Waive document" onClose={() => setWaiving(null)} busy={busy === 'waive'}
          footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy === 'waive'} onClick={waive}>Waive</Button></>}>
          {error && <Banner tone="bad">{error}</Banner>}
          <Field label="Reason" required><textarea value={reason} onChange={event => setReason(event.target.value)} rows={3} /></Field>
        </Dialog>
      )}
    </Panel>
  )
}
