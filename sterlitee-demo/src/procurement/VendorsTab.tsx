import { useState } from 'react'
import { getDownloadURL, ref, uploadBytes } from 'firebase/storage'
import { fmtDate } from '../data/util'
import { storage } from '../firebase'
import { compressImage } from '../imageCompress'
import { Badge, type BadgeTone } from '../ui/Badge'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { DataList, type DataColumn } from '../ui/DataList'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { LoadError } from '../ui/LoadError'
import { Panel } from '../ui/Panel'
import { Behind } from './parts'
import { money, useCallable, useProcList, useWrite, type CatalogueItem, type VendorRow } from './procClient'

export type Vendor = VendorRow & {
  gstin: string; version: number
  // Absent for those who neither buy nor pay.
  pan?: string; bank?: { holder: string; bankName: string; account: string; ifsc: string } | null
  files: { docType: string; name: string; path: string; at: string }[]
}
type VendorList = { rows: Vendor[]; kycDocs: { id: string; label: string; active: boolean }[]; required: boolean; canBuy: boolean }
type Performance = { vendorId: string; vendorName: string; orders: number; orderedPaise: number; receivedPaise: number; acceptedPaise: number; receipts: number; onTime: number; overdue: number }
type PricePoint = { date: string; vendorName: string; orderNumber: string; ratePaise: number; qty: number }

export const KYC: Record<string, { tone: BadgeTone; label: string }> = {
  'not-checked': { tone: 'warn', label: 'Not checked' }, draft: { tone: 'warn', label: 'Not sent yet' }, 'pending-approval': { tone: 'info', label: 'Waiting for approval' },
  approved: { tone: 'good', label: 'Checked' }, rejected: { tone: 'bad', label: 'Rejected' }, changed: { tone: 'bad', label: 'Changed since checked' },
}
const share = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : 'None yet')

export function VendorsTab({ notify }: { notify: (message: string) => void }) {
  const list = useCallable<VendorList>('procVendorList', {})
  const performance = useCallable<{ rows: Performance[] }>('procVendorPerformance', {})
  const [openId, setOpenId] = useState('')
  const data = list.data
  if (list.error && !data) return <LoadError message="Couldn't load vendors" detail={list.error} onRetry={list.reload} />
  const open = data?.rows.find(row => row.id === openId)
  const columns: DataColumn<Vendor>[] = [
    { key: 'name', header: 'Vendor', render: row => row.name },
    ...(data?.rows.some(row => row.pan !== undefined) ? [{ key: 'pan', header: 'PAN', render: (row: Vendor) => row.pan || 'Not given' }] : []),
    { key: 'kyc', header: 'KYC', render: row => <Badge tone={KYC[row.kycState]?.tone ?? 'mute'}>{KYC[row.kycState]?.label ?? row.kycState}</Badge> },
  ]
  return (
    <>
      <Behind list={list} />
      {data?.required && <Banner tone="info">New orders need a vendor whose KYC is checked.</Banner>}
      <DataList label="Vendors" loading={!data} columns={columns} rows={(data?.rows ?? []).filter(row => !row.archived)} rowKey={row => row.id} onOpen={row => setOpenId(row.id)} empty={{ message: 'No vendors yet. Add them under Payables.' }} />
      <Panel title="Delivery record">
        <DataList label="Vendor delivery record" loading={!performance.data && !performance.error} error={performance.error ? { message: performance.error, onRetry: performance.reload } : undefined}
          rows={performance.data?.rows ?? []} rowKey={row => row.vendorId} empty={{ message: 'No approved orders yet.' }} columns={[
            { key: 'vendor', header: 'Vendor', render: row => row.vendorName },
            { key: 'orders', header: 'Orders', render: row => row.orders },
            { key: 'value', header: 'Ordered, before GST', render: row => money(row.orderedPaise) },
            { key: 'accepted', header: 'Accepted of received', render: row => share(row.acceptedPaise, row.receivedPaise) },
            { key: 'time', header: 'On time', render: row => share(row.onTime, row.receipts) },
            { key: 'late', header: 'Overdue', render: row => (row.overdue ? <Badge tone="bad">{row.overdue}</Badge> : 'None') },
          ]} />
      </Panel>
      <PriceHistory />
      {open && data && <VendorDialog key={open.id} vendor={open} data={data} stale={list.stale} onRefused={list.reload} onClose={() => setOpenId('')} onChanged={message => { notify(message); list.reload() }} />}
    </>
  )
}

function PriceHistory() {
  const items = useProcList<CatalogueItem>('item')
  const [itemId, setItemId] = useState('')
  return (
    <Panel title="Price history">
      <Field label="Item">
        <select value={itemId} onChange={event => setItemId(event.target.value)}>
          <option value="">Choose…</option>
          {(items.data?.rows ?? []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </Field>
      {items.error && <Banner tone="bad" action={{ label: 'Try again', onClick: items.reload }}>{items.error}</Banner>}
      {itemId && <Prices itemId={itemId} />}
    </Panel>
  )
}

function Prices({ itemId }: { itemId: string }) {
  const found = useCallable<{ rows: PricePoint[] }>('procPriceHistory', { itemId })
  if (found.error) return <Banner tone="bad" action={{ label: 'Try again', onClick: found.reload }}>{found.error}</Banner>
  if (!found.data) return <p>Loading…</p>
  if (!found.data.rows.length) return <p>Not ordered yet.</p>
  return (
    <ul className="proc-list">
      {[...found.data.rows].reverse().map(row => <li key={row.orderNumber}><span>{fmtDate(row.date)}: {row.vendorName}, {row.orderNumber}</span><b>{money(row.ratePaise)}</b></li>)}
    </ul>
  )
}

const FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png']

export function VendorDialog({ vendor, data, stale, onRefused, onClose, onChanged }: { vendor: Vendor; data: VendorList; stale?: boolean; onRefused?: () => void; onClose: () => void; onChanged: (message: string) => void }) {
  const [bank, setBank] = useState({ holder: vendor.bank?.holder ?? '', bankName: vendor.bank?.bankName ?? '', ifsc: vendor.bank?.ifsc ?? '', account: '' })
  const [docType, setDocType] = useState('')
  const { busy, error, setError, run } = useWrite(onRefused)
  const [uploading, setUploading] = useState(false)
  // The record as this dialog knows it: it moves only with this dialog's own saves, so nobody else's are overwritten unseen.
  const [version, setVersion] = useState(vendor.version)
  const editable = data.canBuy && vendor.kycState !== 'pending-approval'
  const set = (patch: Partial<typeof bank>) => setBank(current => ({ ...current, ...patch }))
  const write = async (name: string, request: Record<string, unknown>, done: string) => {
    const saved = await run<{ version: number }>(name, { vendorId: vendor.id, version, ...request })
    if (!saved) return false
    setVersion(saved.version)
    onChanged(done)
    return true
  }
  const saveBank = async () => {
    // A typed account number is not kept on screen once it is stored.
    if (await write('procVendorKycSave', { bank }, 'Bank details saved')) set({ account: '' })
  }
  const unsaved = !!bank.account.trim() || (['holder', 'bankName', 'ifsc'] as const).some(key => bank[key].trim() !== (vendor.bank?.[key] ?? ''))
  const submit = () => (unsaved ? setError('Save the bank details first') : write('procVendorKycSubmit', {}, 'Sent for approval'))
  const store = async (file: File, path: string) => {
    setUploading(true)
    try {
      await uploadBytes(ref(storage, path), file, { contentType: file.type })
      return true
    } catch {
      setError('The upload failed. Try again.')
      return false
    } finally {
      setUploading(false)
    }
  }
  const upload = async (file: File) => {
    if (!docType) return setError('Choose what the document is first')
    if (!FILE_TYPES.includes(file.type)) return setError('Upload a PDF, JPG or PNG')
    const sent = file.type === 'application/pdf' ? file : await compressImage(file)
    if (sent.size <= 0 || sent.size > 10 * 1024 * 1024) return setError('File must be 10 MB or smaller')
    // A new path for every upload, so an earlier version is never overwritten.
    const path = `vendors/${vendor.id}/${docType}-${Date.now()}-${sent.name.replace(/[^\w.-]/g, '_')}`
    if (await store(sent, path)) await write('procVendorFileAdd', { docType, name: sent.name, path }, 'Document added')
  }
  const openFile = async (path: string) => {
    try {
      window.open(await getDownloadURL(ref(storage, path)), '_blank', 'noopener')
    } catch {
      setError("Couldn't open the file")
    }
  }
  return (
    <Dialog title={vendor.name} size="wide" onClose={onClose} busy={busy || uploading} footer={editable && vendor.kycState !== 'approved' && vendor.bank
      ? <Button variant="primary" busy={busy} disabled={stale} onClick={() => void submit()}>Send for approval</Button> : undefined}>
      {error && <Banner tone="bad" refusal>{error}</Banner>}
      {vendor.kycState === 'changed' && <Banner tone="bad">The PAN, GSTIN or bank changed after it was checked. Send it for approval again.</Banner>}
      {vendor.kycState === 'rejected' && <Banner tone="bad">Rejected. Correct it and send it again.</Banner>}
      <p><Badge tone={KYC[vendor.kycState]?.tone ?? 'mute'}>{KYC[vendor.kycState]?.label ?? vendor.kycState}</Badge> {vendor.pan !== undefined && `PAN ${vendor.pan || 'not given'}, `}GSTIN {vendor.gstin || 'not given'}. Change these under Payables.</p>
      {vendor.bank !== undefined && <Panel title="Bank account">
        {vendor.bank && <p>{vendor.bank.holder}, {vendor.bank.bankName}, account {vendor.bank.account}, {vendor.bank.ifsc}</p>}
        {!vendor.bank && !editable && <p>Not given.</p>}
        {editable && <>
          <Field label="Account holder" required><input maxLength={100} value={bank.holder} onChange={event => set({ holder: event.target.value })} /></Field>
          <Field label="Bank" required><input maxLength={80} value={bank.bankName} onChange={event => set({ bankName: event.target.value })} /></Field>
          <Field label="IFSC" required><input maxLength={11} autoCapitalize="characters" value={bank.ifsc} onChange={event => set({ ifsc: event.target.value.toUpperCase() })} /></Field>
          <Field label="Account number" required={!vendor.bank} hint={vendor.bank ? 'Blank keeps the one on file' : undefined}><input inputMode="numeric" maxLength={24} value={bank.account} onChange={event => set({ account: event.target.value })} /></Field>
          <Button busy={busy} disabled={stale} onClick={() => void saveBank()}>Save bank details</Button>
        </>}
      </Panel>}
      {data.canBuy && <Panel title="Documents">
        <ul className="proc-list">
          {vendor.files.map(file => (
            <li key={file.path}><span>{data.kycDocs.find(doc => doc.id === file.docType)?.label ?? file.docType}: {file.name}, {fmtDate(file.at)}</span><Button size="sm" onClick={() => void openFile(file.path)}>Open</Button></li>
          ))}
        </ul>
        {!vendor.files.length && <p>No documents.</p>}
        {editable && <>
          <Field label="Document" required>
            <select value={docType} onChange={event => setDocType(event.target.value)}>
              <option value="">Choose…</option>
              {data.kycDocs.filter(doc => doc.active).map(doc => <option key={doc.id} value={doc.id}>{doc.label}</option>)}
            </select>
          </Field>
          <Field label="File" hint={uploading ? 'Uploading…' : 'PDF, JPG or PNG, up to 10 MB'}><input type="file" accept={FILE_TYPES.join(',')} disabled={busy || uploading || stale} onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void upload(file) }} /></Field>
        </>}
      </Panel>}
    </Dialog>
  )
}
