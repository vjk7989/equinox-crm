import { useState } from 'react'
import { useCrmSettings } from '../crm/crmSettings'
import { Field } from '../ui/Field'
import { Select } from '../ui/Select'
import { FormDialog } from '../partners/PartnerDialogs'
import { rupeesToPaise } from '../finance/cashFlowClient'
import type { CallResult } from '../crm/receivablesClient'
import { loadReport, money, requestReallocation, saveCampaign, saveSpend, setBudget, thisMonth, type Budget, type Campaign, type Report, type SpendRow } from './marketingClient'

type Option = { id: string; label: string }
export type DialogProps = { report: Report; projects: Option[]; onClose: () => void; onSaved: (message: string) => void }

// One submit at a time; a refusal stays in the open dialog with the server's words.
function useSubmit(done: (data: Record<string, any>) => void) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (call: () => Promise<CallResult<Record<string, any>>>) => {
    setBusy(true)
    setError('')
    const result = await call()
    setBusy(false)
    if (result.ok) done(result.data)
    else setError(result.error)
  }
  return { busy, error, run, fail: setError }
}

const choices = (items: Option[], none: string) => [{ value: '', label: none }, ...items.map(item => ({ value: item.id, label: item.label }))]
// A retired channel stays selectable on the record that already has it.
const channelChoices = (report: Report, current = '') => choices(report.channelOptions.filter(item => item.active || item.id === current), 'Choose a channel')
// A record keeps a retired agency or project, so it stays listed: a list without it would show another choice.
const keeping = (items: Option[], current: string, label: string) => (current && !items.some(item => item.id === current) ? [...items, { id: current, label }] : items)
const agencyChoices = (report: Report, current = '') => choices(keeping(report.agencyOptions.map(item => ({ id: item.id, label: item.name })), current, report.agencies.find(item => item.agencyId === current)?.name || `Retired agency (${current})`), 'No agency')
function useProjectChoices(projects: Option[], current: string, none: string) {
  const { lists } = useCrmSettings()
  return choices(keeping(projects, current, lists.projects.find(item => item.id === current)?.label ?? current), none)
}
const rupeeText = (paise: number) => String(paise / 100)

export function ConfirmDialog({ title, action, text, call, onClose, onSaved, done }: { title: string; action: string; text: string; call: () => Promise<CallResult<Record<string, any>>>; onClose: () => void; onSaved: (message: string) => void; done: string }) {
  const { busy, error, run } = useSubmit(() => onSaved(done))
  return <FormDialog title={title} save={action} busy={busy} error={error} onClose={onClose} onSave={() => run(call)}><p>{text}</p></FormDialog>
}

export function CampaignDialog({ campaign, report, projects, onClose, onSaved }: DialogProps & { campaign?: Campaign }) {
  const [form, setForm] = useState({ name: campaign?.name ?? '', channelId: campaign?.channelId ?? '', projectId: campaign?.projectId ?? '', agencyId: campaign?.agencyId ?? '', startDate: campaign?.startDate ?? '', endDate: campaign?.endDate ?? '', note: campaign?.note ?? '' })
  const { busy, error, run } = useSubmit(() => onSaved('Campaign saved'))
  const projectOptions = useProjectChoices(projects, campaign?.projectId ?? '', 'All projects')
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }))
  return (
    <FormDialog title={campaign ? 'Edit campaign' : 'Add campaign'} save="Save" busy={busy} error={error} disabled={!form.name.trim() || !form.channelId} onClose={onClose}
      onSave={() => run(() => saveCampaign({ ...form, ...(campaign ? { id: campaign.id, version: campaign.version } : {}) }))}>
      <Field label="Name" required><input value={form.name} onChange={event => set({ name: event.target.value })} /></Field>
      <Select label="Channel" value={form.channelId} options={channelChoices(report, campaign?.channelId)} onChange={channelId => set({ channelId })} />
      <Select label="Project" value={form.projectId} options={projectOptions} onChange={projectId => set({ projectId })} />
      <Select label="Agency" value={form.agencyId} options={agencyChoices(report, campaign?.agencyId)} onChange={agencyId => set({ agencyId })} />
      <Field label="Start date"><input type="date" value={form.startDate} onChange={event => set({ startDate: event.target.value })} /></Field>
      <Field label="End date"><input type="date" value={form.endDate} onChange={event => set({ endDate: event.target.value })} /></Field>
      <Field label="Note"><input value={form.note} onChange={event => set({ note: event.target.value })} /></Field>
    </FormDialog>
  )
}

export function SpendDialog({ row, report, projects, onClose, onSaved }: DialogProps & { row?: SpendRow }) {
  const [form, setForm] = useState({ month: row?.month ?? thisMonth(), channelId: row?.channelId ?? '', amount: row ? rupeeText(row.paise) : '', projectId: row?.projectId ?? '', agencyId: row?.agencyId ?? '', campaignId: row?.campaignId ?? '', billId: row?.billId ?? '', note: row?.note ?? '' })
  const { busy, error, run, fail } = useSubmit(() => onSaved('Spend saved'))
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }))
  const projectOptions = useProjectChoices(projects, row?.projectId ?? '', 'Not for one project')
  const campaigns = keeping(report.campaigns.filter(item => item.channelId === form.channelId).map(item => ({ id: item.id, label: item.name })), form.campaignId, 'Archived campaign')
  const bills = report.bills.map(bill => ({ id: bill.id, label: `${bill.number || bill.vendorBillNo || bill.id} · ${money(bill.taxablePaise)}` }))
  // The row's own bill stays listed even when this user cannot link bills.
  if (row?.billId && !bills.some(bill => bill.id === row.billId)) bills.push({ id: row.billId, label: `Linked bill · ${money(row.paise)}` })
  const save = () => {
    const paise = form.billId ? undefined : rupeesToPaise(form.amount)
    if (paise === null) return fail('Enter a valid amount')
    const { amount: _typed, projectId, ...rest } = form
    // With a bill the server takes the amount and project from it.
    return run(() => saveSpend({ ...rest, ...(form.billId ? {} : { paise, projectId }), ...(row ? { id: row.id, version: row.version } : {}) }))
  }
  return (
    <FormDialog title={row ? 'Edit spend' : 'Add spend'} save="Save" busy={busy} error={error} disabled={!form.month || !form.channelId || (!form.billId && !form.amount.trim())} onClose={onClose} onSave={save}>
      <Field label="Month" required><input type="month" value={form.month} onChange={event => set({ month: event.target.value })} /></Field>
      <Select label="Channel" value={form.channelId} options={channelChoices(report, row?.channelId)} onChange={channelId => set({ channelId, campaignId: '' })} />
      {bills.length > 0 && <Select label="Finance bill" value={form.billId} options={choices(bills, 'No bill, type the amount')} onChange={billId => set({ billId })} />}
      {!form.billId && <Field label="Amount (₹)" required><input inputMode="decimal" value={form.amount} onChange={event => set({ amount: event.target.value })} /></Field>}
      {!form.billId && <Select label="Project" value={form.projectId} options={projectOptions} onChange={projectId => set({ projectId })} />}
      <Select label="Agency" value={form.agencyId} options={agencyChoices(report, row?.agencyId)} onChange={agencyId => set({ agencyId })} />
      {campaigns.length > 0 && <Select label="Campaign" value={form.campaignId} options={choices(campaigns, 'No campaign')} onChange={campaignId => set({ campaignId })} />}
      <Field label="Note"><input value={form.note} onChange={event => set({ note: event.target.value })} /></Field>
    </FormDialog>
  )
}

export function BudgetDialog({ budget, report, onClose, onSaved }: DialogProps & { budget?: Budget }) {
  const [form, setForm] = useState({ month: budget?.month ?? thisMonth(), channelId: budget?.channelId ?? '', amount: budget ? rupeeText(budget.paise) : '', reason: '' })
  const { busy, error, run, fail } = useSubmit(data => onSaved(data.warning ? `Budget saved. ${data.warning}.` : 'Budget saved'))
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }))
  const save = () => {
    const paise = rupeesToPaise(form.amount)
    if (paise === null) return fail('Enter a valid amount')
    return run(async () => {
      let budgets = report.budgets
      // The report holds only the months on screen: another month's budget is asked for.
      if (!budget && !report.months.some(row => row.month === form.month)) {
        const own = await loadReport(form.month, form.month, '')
        if (!own.ok) return own
        budgets = own.data.budgets
      }
      // An existing budget is changed with its version, so two admins cannot overwrite each other.
      const existing = budgets.find(item => item.month === form.month && item.channelId === form.channelId)
      return setBudget({ month: form.month, channelId: form.channelId, paise, reason: form.reason, ...(existing ? { version: existing.version } : {}) })
    })
  }
  return (
    <FormDialog title={budget ? 'Change budget' : 'Set budget'} save="Save" busy={busy} error={error} disabled={!form.month || !form.channelId || !form.amount.trim()} onClose={onClose} onSave={save}>
      <Field label="Month" required><input type="month" value={form.month} disabled={!!budget} onChange={event => set({ month: event.target.value })} /></Field>
      <Select label="Channel" value={form.channelId} disabled={!!budget} options={channelChoices(report, budget?.channelId)} onChange={channelId => set({ channelId })} />
      <Field label="Budget (₹)" required><input inputMode="decimal" value={form.amount} onChange={event => set({ amount: event.target.value })} /></Field>
      <Field label="Reason"><input value={form.reason} onChange={event => set({ reason: event.target.value })} /></Field>
    </FormDialog>
  )
}

export function ReallocationDialog({ budget, report, onClose, onSaved }: DialogProps & { budget: Budget }) {
  const [form, setForm] = useState({ toChannelId: '', amount: '', reason: '' })
  const { busy, error, run, fail } = useSubmit(() => onSaved('Sent for approval'))
  const set = (patch: Partial<typeof form>) => setForm(current => ({ ...current, ...patch }))
  const from = report.channelOptions.find(item => item.id === budget.channelId)?.label ?? budget.channelId
  const save = () => {
    const paise = rupeesToPaise(form.amount)
    if (!paise) return fail('Enter a valid amount')
    return run(() => requestReallocation({ month: budget.month, fromChannelId: budget.channelId, toChannelId: form.toChannelId, paise, reason: form.reason }))
  }
  return (
    <FormDialog title={`Move budget from ${from}, ${budget.month}`} save="Send for approval" busy={busy} error={error} disabled={!form.toChannelId || !form.amount.trim() || !form.reason.trim()} onClose={onClose} onSave={save}>
      <Select label="To channel" value={form.toChannelId} options={choices(report.channelOptions.filter(item => item.active && item.id !== budget.channelId), 'Choose a channel')} onChange={toChannelId => set({ toChannelId })} />
      <Field label="Amount (₹)" hint={`Not yet spent: ${money(Math.max(0, budget.paise - budget.spentPaise))}`} required><input inputMode="decimal" value={form.amount} onChange={event => set({ amount: event.target.value })} /></Field>
      <Field label="Reason" required><input value={form.reason} onChange={event => set({ reason: event.target.value })} /></Field>
    </FormDialog>
  )
}
