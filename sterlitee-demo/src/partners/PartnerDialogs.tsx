import { useRef, useState, type ReactNode } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { searchLeads } from '../crm/leadPick'
import { maskName, maskPhone, usePhoneMasked } from '../crm/mask'
import type { CallResult } from '../crm/receivablesClient'
import {
  checkAttribution, FILE_TYPES, KIND_LABEL, requestAttribution, savePartner, uploadPartnerFile,
  type AttributionCheck, type FileMeta, type Partner, type PartnerForm, type PartnerKind,
} from './partnersClient'

type Row = Record<string, any>

// One submit at a time; a refusal stays in the open dialog with the server's words.
export function useCall(onDone: () => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (call: () => Promise<CallResult<unknown>>) => {
    setBusy(true)
    setError('')
    const result = await call()
    setBusy(false)
    if (result.ok) onDone()
    else setError(result.error)
  }
  return { busy, error, run }
}

type FrameProps = { title: string; save: string; busy: boolean; error: string; disabled?: boolean; onClose: () => void; onSave: () => void; children: ReactNode }
export function FormDialog({ title, save, busy, error, disabled, onClose, onSave, children }: FrameProps) {
  return (
    <Dialog title={title} onClose={onClose} busy={busy}
      footer={requestClose => <><Button disabled={busy} onClick={requestClose}>Cancel</Button><Button variant="primary" busy={busy} disabled={disabled} onClick={onSave}>{save}</Button></>}>
      {error && <Banner tone="bad">{error}</Banner>}
      {children}
    </Dialog>
  )
}

const blank: PartnerForm = { kind: 'cp', name: '', pan: '', gstin: '', state: '', reraNo: '', reraExpiry: '', vendorId: '' }
const formOf = ({ id, version, kind, name, pan, gstin, state, reraNo, reraExpiry, vendorId }: Partner): PartnerForm => ({ id, version, kind, name, pan, gstin, state, reraNo, reraExpiry, vendorId })

// `unlisted`: names on the channel partner list that have no registry record yet.
export function PartnerFormDialog({ partner, unlisted, onClose, onSaved }: { partner?: Partner; unlisted: { id: string; label: string }[]; onClose: () => void; onSaved: (message: string) => void }) {
  const [form, setForm] = useState<PartnerForm>(() => (partner ? formOf(partner) : blank))
  const set = (changes: Partial<PartnerForm>) => setForm(current => ({ ...current, ...changes }))
  const [status, setStatus] = useState('')
  const { busy, error, run } = useCall(() => onSaved('Partner saved'))
  const save = () => run(async () => {
    const result = await savePartner(form)
    if (result.ok) setStatus(result.data.status)
    return result
  })
  const text = (key: 'name' | 'pan' | 'gstin' | 'state' | 'reraNo', label: string, max: number, required = false) => (
    <Field label={label} required={required}><input value={form[key]} maxLength={max} onChange={event => set({ [key]: event.target.value })} /></Field>
  )
  return (
    <FormDialog title={partner ? 'Edit partner' : 'Add partner'} save={partner?.status === 'rejected' ? 'Save and send again' : 'Save'} busy={busy} error={error} disabled={!form.name.trim() || status !== ''} onClose={onClose} onSave={() => void save()}>
      <Field label="Type" required><select value={form.kind} disabled={Boolean(partner)} onChange={event => set({ kind: event.target.value as PartnerKind, listItemId: undefined })}>
        {(Object.keys(KIND_LABEL) as PartnerKind[]).map(kind => <option key={kind} value={kind}>{KIND_LABEL[kind]}</option>)}</select></Field>
      {!partner && form.kind === 'cp' && unlisted.length > 0 && (
        <Field label="Already on the channel partner list" hint="Keeps its past leads and commissions."><select value={form.listItemId ?? ''} onChange={event => {
          const picked = unlisted.find(item => item.id === event.target.value)
          set({ listItemId: picked?.id, ...(picked ? { name: picked.label } : {}) })
        }}><option value="">No, a new partner</option>{unlisted.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select></Field>
      )}
      {text('name', 'Name', 120, true)}
      {text('pan', 'PAN', 10)}
      {text('gstin', 'GSTIN', 15)}
      {text('state', 'State', 60)}
      {text('reraNo', 'RERA number', 60)}
      <Field label="RERA expiry"><input type="date" value={form.reraExpiry} onChange={event => set({ reraExpiry: event.target.value })} /></Field>
    </FormDialog>
  )
}

export function UploadDialog({ partnerId, kind, docType, label, onClose, onSaved }: { partnerId: string; kind: FileMeta['kind']; docType: string; label: string; onClose: () => void; onSaved: (message: string) => void }) {
  const [name, setName] = useState(label)
  const [expiresOn, setExpiresOn] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const { busy, error, run } = useCall(() => onSaved('File uploaded'))
  return (
    <FormDialog title={`Upload ${label}`} save="Upload" busy={busy} error={error} disabled={!file || !name.trim()} onClose={onClose}
      onSave={() => { if (file) void run(() => uploadPartnerFile(partnerId, { kind, docType, name: name.trim(), expiresOn }, file)) }}>
      <Field label="Name" required><input value={name} maxLength={120} onChange={event => setName(event.target.value)} /></Field>
      <Field label="Expiry date" hint="Leave empty if it does not expire."><input type="date" value={expiresOn} onChange={event => setExpiresOn(event.target.value)} /></Field>
      <Field label="File" required hint="PDF, JPG or PNG, up to 10 MB."><input type="file" accept={FILE_TYPES.join(',')} onChange={event => setFile(event.target.files?.[0] ?? null)} /></Field>
    </FormDialog>
  )
}

// A request only: the customer moves when the approval is given on the Approvals page.
export function AttributionDialog({ partner, leads, onClose, onSaved }: { partner: Partner; leads: Row[]; onClose: () => void; onSaved: (message: string) => void }) {
  const masked = usePhoneMasked()
  const [query, setQuery] = useState('')
  const [lead, setLead] = useState<Row | null>(null)
  const [check, setCheck] = useState<AttributionCheck | null>(null)
  const [checkError, setCheckError] = useState('')
  const [to, setTo] = useState(partner.id)
  const [reason, setReason] = useState('')
  const { busy, error, run } = useCall(() => onSaved('Sent for approval'))
  // Only the answer for the customer picked last is shown.
  const asked = useRef(0)
  const matches: Row[] = lead || query.trim().length < 2 ? [] : searchLeads(leads, [], query).matches
  const pick = async (picked: Row) => {
    setLead(picked)
    setCheck(null)
    setCheckError('')
    const turn = ++asked.current
    const result = await checkAttribution(String(picked.id))
    if (turn !== asked.current) return
    if (result.ok) setCheck(result.data)
    else setCheckError(result.error)
  }
  const name = (row: Row) => `${maskName(masked, row.name)} · ${masked ? maskPhone(row.phone) : String(row.phone ?? '')}`
  return (
    <FormDialog title="Change a customer's partner" save="Send for approval" busy={busy} error={error || checkError} disabled={!check || !reason.trim()} onClose={onClose}
      onSave={() => { if (lead) void run(() => requestAttribution({ leadId: String(lead.id), partnerId: to, reason: reason.trim() })) }}>
      <Field label="Customer" required><input value={lead ? name(lead) : query} placeholder="Search lead by name or phone" autoComplete="off" onChange={event => { asked.current++; setLead(null); setCheck(null); setCheckError(''); setQuery(event.target.value) }} /></Field>
      {matches.length > 0 && <ul>{matches.map(row => <li key={String(row.id)}><Button variant="link" onClick={() => void pick(row)}>{name(row)}</Button></li>)}</ul>}
      {!lead && query.trim().length >= 2 && !matches.length && <p className="muted" role="status">No matching lead</p>}
      {lead && !check && !checkError && <p className="muted" role="status">Checking who came first</p>}
      {check && <>
        <p>Now with: <b>{check.current || 'Company'}</b></p>
        {check.note && <Banner tone="warn">{check.note}</Banner>}
        <ul>{check.entries.map((entry, index) => <li key={index}>{entry.day || 'No date'}: {entry.partnerName || 'Company'}{entry.source ? ` (${entry.source})` : ''}{index === 0 ? ' - earliest' : ''}</li>)}</ul>
      </>}
      <Field label="Move to" required><select value={to} onChange={event => setTo(event.target.value)}><option value={partner.id}>{partner.name}</option><option value="">Company (no partner)</option></select></Field>
      <Field label="Reason" required><textarea rows={3} maxLength={300} value={reason} onChange={event => setReason(event.target.value)} /></Field>
    </FormDialog>
  )
}

export function ReasonDialog({ title, save, onClose, onSaved, send }: { title: string; save: string; onClose: () => void; onSaved: () => void; send: (reason: string) => Promise<CallResult<unknown>> }) {
  const [reason, setReason] = useState('')
  const { busy, error, run } = useCall(onSaved)
  return (
    <FormDialog title={title} save={save} busy={busy} error={error} disabled={!reason.trim()} onClose={onClose} onSave={() => void run(() => send(reason.trim()))}>
      <Field label="Reason" required><textarea rows={3} maxLength={300} value={reason} onChange={event => setReason(event.target.value)} /></Field>
    </FormDialog>
  )
}
