import { useMemo, useState } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { Select } from '../ui/Select'
import { DataList, type DataColumn } from '../ui/DataList'
import { inr } from '../data/util'
import type { BankAccount, BankFormat } from '../../functions/src/crm/financeSettingsLib'
import type { BankLine } from '../../functions/src/crm/bankCsvLib'
import { MAX_CSV_CHARS, PREVIEW_LINES, canImport, importMessage, importStatement, previewStatement } from './bankClient'

const rupees = (paise: number) => inr(paise / 100)
const COLUMNS: DataColumn<BankLine>[] = [
  { key: 'row', header: 'Row', render: line => line.rowNo },
  { key: 'date', header: 'Date', render: line => line.date },
  { key: 'narration', header: 'Narration', render: line => line.narration },
  { key: 'ref', header: 'Reference', render: line => line.reference },
  { key: 'dr', header: 'Debit', render: line => <span className="num">{line.direction === 'debit' ? rupees(line.amountPaise) : ''}</span> },
  { key: 'cr', header: 'Credit', render: line => <span className="num">{line.direction === 'credit' ? rupees(line.amountPaise) : ''}</span> },
]

type Props = { accounts: BankAccount[]; formats: BankFormat[]; accountId?: string; onClose: () => void; onDone: (message: string) => void }

export function BankImportDialog({ accounts, formats, accountId = '', onClose, onDone }: Props) {
  const openAccounts = accounts.filter(account => !account.archived)
  const openFormats = formats.filter(format => !format.archived)
  const [account, setAccount] = useState(accountId || openAccounts[0]?.id || '')
  const [formatId, setFormatId] = useState(openFormats[0]?.id ?? '')
  const [csv, setCsv] = useState('')
  const [fileName, setFileName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const format = openFormats.find(item => item.id === formatId)
  const preview = useMemo(() => (csv ? previewStatement(csv, format) : null), [csv, format])
  const pick = async (file: File | undefined) => {
    setError('')
    if (!file) return
    if (file.size > MAX_CSV_CHARS * 2) { setError('The file is too large'); return }
    setFileName(file.name)
    setCsv(await file.text())
  }
  const submit = async () => {
    setBusy(true); setError('')
    const result = await importStatement({ accountId: account, formatId, csv, fileName })
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    onDone(importMessage(result.data))
  }
  return (
    <Dialog title="Import bank statement" size="wide" onClose={onClose} busy={busy} footer={requestClose => (
      <>
        <Button onClick={requestClose} disabled={busy}>Cancel</Button>
        <Button variant="primary" busy={busy} disabled={!account || !formatId || !preview || !canImport(preview)} onClick={submit}>Import</Button>
      </>
    )}>
      {error && <Banner tone="bad">{error}</Banner>}
      <Select label="Bank account" value={account} onChange={setAccount} options={openAccounts.map(item => ({ value: item.id, label: `${item.label}${item.last4 ? ` (${item.last4})` : ''}` }))} />
      <Select label="Statement format" value={formatId} onChange={setFormatId} options={openFormats.map(item => ({ value: item.id, label: item.label }))} />
      <Field label="Statement file (CSV)" required><input type="file" accept=".csv,text/csv" onChange={event => { void pick(event.target.files?.[0]) }} /></Field>
      {preview && (
        <>
          {preview.problem && <Banner tone="bad">{preview.problem}</Banner>}
          <p>{preview.lines.length} line{preview.lines.length === 1 ? '' : 's'} read, {preview.errors.length} with errors. Debits <span className="num">{rupees(preview.debitPaise)}</span>, credits <span className="num">{rupees(preview.creditPaise)}</span>.</p>
          {preview.errors.length > 0 && (
            <Banner tone="bad">Fix these rows before importing: {preview.errors.slice(0, PREVIEW_LINES).map(item => `row ${item.rowNo}: ${item.message}`).join('; ')}{preview.errors.length > PREVIEW_LINES ? `; and ${preview.errors.length - PREVIEW_LINES} more` : ''}</Banner>
          )}
          <DataList label={`First ${PREVIEW_LINES} lines`} rows={preview.sample} columns={COLUMNS} rowKey={line => String(line.rowNo)} empty={{ message: 'No lines could be read' }} />
        </>
      )}
    </Dialog>
  )
}
