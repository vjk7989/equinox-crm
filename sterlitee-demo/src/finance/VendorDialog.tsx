import { useState } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { saveVendor, vendorErrors, type Row, type VendorDraft } from './financeClient'

type Props = {
  initial: VendorDraft
  vendors: Row[]
  kinds: { id: string; label: string }[]
  tdsSections: { id: string; label: string }[]
  onClose: () => void
  onDone: (message: string) => void
}

export function VendorDialog({ initial, vendors, kinds, tdsSections, onClose, onDone }: Props) {
  const [draft, setDraft] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tried, setTried] = useState(false)
  const errors = vendorErrors(draft, { kindIds: kinds.map(kind => kind.id), tdsIds: tdsSections.map(section => section.id), vendors })
  const shown = (field: keyof typeof errors) => (tried || draft[field as keyof VendorDraft] !== '' ? errors[field] : undefined)
  const set = (change: Partial<VendorDraft>) => setDraft({ ...draft, ...change })
  const submit = async () => {
    setTried(true)
    if (Object.keys(errors).length) return
    setBusy(true); setError('')
    const result = await saveVendor(draft)
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone(draft.id ? 'Vendor saved.' : 'Vendor added.')
  }
  return (
    <Dialog title={draft.id ? 'Edit vendor' : 'Add vendor'} onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} onClick={submit}>Save vendor</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <Field label="Name" required error={shown('name')}><input value={draft.name} maxLength={120} onChange={event => set({ name: event.target.value })} /></Field>
      <Field label="Kind" required error={tried ? errors.kindId : undefined}>
        <select value={draft.kindId} onChange={event => set({ kindId: event.target.value })}>
          <option value="">Choose…</option>
          {kinds.map(kind => <option key={kind.id} value={kind.id}>{kind.label}</option>)}
        </select>
      </Field>
      <Field label="PAN" error={shown('pan')}><input value={draft.pan} maxLength={10} onChange={event => set({ pan: event.target.value.toUpperCase() })} /></Field>
      <Field label="GSTIN" error={shown('gstin')}><input value={draft.gstin} maxLength={15} onChange={event => set({ gstin: event.target.value.toUpperCase() })} /></Field>
      <Field label="State" hint="Decides CGST and SGST or IGST on their bills"><input value={draft.state} maxLength={60} onChange={event => set({ state: event.target.value })} /></Field>
      <Field label="Pays tax as">
        <select value={draft.payeeKind} onChange={event => set({ payeeKind: event.target.value as VendorDraft['payeeKind'] })}><option value="company">A company</option><option value="individual">An individual</option></select>
      </Field>
      <Field label="Default TDS section" error={shown('tdsSection')}>
        <select value={draft.tdsSection} onChange={event => set({ tdsSection: event.target.value })}>
          <option value="">No TDS</option>
          {tdsSections.map(section => <option key={section.id} value={section.id}>{section.id} {section.label}</option>)}
        </select>
      </Field>
      <Field label="Payment terms (days)" error={shown('termsDays')}><input inputMode="numeric" value={draft.termsDays} onChange={event => set({ termsDays: event.target.value })} /></Field>
      <Field label="Contact name"><input value={draft.contactName} maxLength={100} onChange={event => set({ contactName: event.target.value })} /></Field>
      <Field label="Contact phone"><input value={draft.contactPhone} maxLength={30} onChange={event => set({ contactPhone: event.target.value })} /></Field>
      <Field label="Contact email"><input type="email" value={draft.contactEmail} maxLength={100} onChange={event => set({ contactEmail: event.target.value })} /></Field>
      <Field label="Bank name"><input value={draft.bankName} maxLength={80} onChange={event => set({ bankName: event.target.value })} /></Field>
      <Field label="Account, last four digits" hint="Only these four digits are kept" error={shown('bankLast4')}><input inputMode="numeric" maxLength={4} value={draft.bankLast4} onChange={event => set({ bankLast4: event.target.value })} /></Field>
    </Dialog>
  )
}
