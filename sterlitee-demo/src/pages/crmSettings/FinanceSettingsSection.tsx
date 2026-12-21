import { useState } from 'react'
import {
  DATE_FORMATS,
  DEFAULT_FINANCE,
  FINANCE_ROLE_KEYS,
  type DateFormat,
  type FinanceRoleKey,
  type TaxMode,
  type TrackKey,
} from '../../../functions/src/crm/financeSettingsLib'
import { Tabs } from '../../ui/Tabs'
import { accessOf, draftErrors, draftOf, nextId, settingsOf, type AccountDraft, type FinanceDraft, type FormatDraft, type NameRow, type RuleDraft } from './financeSettingsForm'
import { SectionFrame, useDraft, type SectionProps } from './section'

const TABS = [
  { id: 'roles', label: 'Roles' },
  { id: 'tax', label: 'Tax' },
  { id: 'accounts', label: 'Bank accounts' },
  { id: 'formats', label: 'Bank formats' },
  { id: 'ledger', label: 'Ledger names' },
  { id: 'budget', label: 'Budget' },
  { id: 'refund', label: 'Refund' },
  { id: 'cash', label: 'Cash & profit' },
] as const
type TabId = typeof TABS[number]['id']

const ROLE_KEY_LABELS: Record<FinanceRoleKey, string> = {
  viewFinance: 'See finance pages', recordBill: 'Record vendor bills', requestPayment: 'Request a vendor payment', recordPayment: 'Record a vendor payment',
  setBudget: 'Set budgets', requestRefund: 'Request a refund', recordRefund: 'Record a refund', bankImport: 'Import bank statements',
  export: 'Export to Tally and Zoho', commission: 'Pay commissions', loans: 'Manage loans',
}
const MODE_LABELS: Record<TaxMode, string> = { exempt: 'Exempt', inclusive: 'Inclusive of GST', exclusive: 'GST added on top' }
const TRACK_LABELS: Record<TrackKey, string> = { ats: 'ATS (land)', atb: 'ATB (construction)' }

type Update = (change: (draft: FinanceDraft) => FinanceDraft) => void
const swap = <TItem,>(list: TItem[], index: number, next: TItem): TItem[] => list.map((item, i) => (i === index ? next : item))

function RuleFields({ label, rule, onChange }: { label: string; rule: RuleDraft; onChange: (rule: RuleDraft) => void }) {
  return (
    <>
      <label><span>{label}</span>
        <select value={rule.mode} onChange={event => { const mode = event.target.value as TaxMode; onChange({ mode, rate: mode === 'exempt' ? '' : rule.rate }) }}>
          {(Object.keys(MODE_LABELS) as TaxMode[]).map(mode => <option key={mode} value={mode}>{MODE_LABELS[mode]}</option>)}
        </select>
      </label>
      <label><span>{label}: GST rate (%)</span>
        <input inputMode="decimal" disabled={rule.mode === 'exempt'} value={rule.rate} onChange={event => onChange({ ...rule, rate: event.target.value })} />
      </label>
    </>
  )
}

function TextField({ label, value, onChange, hint, type }: { label: string; value: string; onChange: (value: string) => void; hint?: string; type?: 'date' }) {
  return <label><span>{label}</span><input type={type} value={value} onChange={event => onChange(event.target.value)} />{hint && <span className="hr-muted">{hint}</span>}</label>
}

function RoleChecks({ label, value, onChange, roleName, lockAdmin, options }: { label: string; value: string[]; onChange: (value: string[]) => void; roleName: (id: string) => string; lockAdmin: boolean; options: string[] }) {
  return (
    <fieldset>
      <legend>{label}</legend>
      {options.map(id => (
        <label key={id} className="hr-check">
          <input type="checkbox" checked={value.includes(id)} disabled={lockAdmin && id === 'admin'} onChange={event => onChange(event.target.checked ? [...value, id] : value.filter(item => item !== id))} /> {roleName(id)}
        </label>
      ))}
    </fieldset>
  )
}

function NameRows({ title, hint, rows, keyLabel, onChange }: { title: string; hint: string; rows: NameRow[]; keyLabel: string; onChange: (rows: NameRow[]) => void }) {
  return (
    <div>
      <h3>{title}</h3>
      <p className="hr-muted">{hint}</p>
      {rows.map((row, index) => (
        <div key={index} className="cset-grid">
          <label><span>{keyLabel}</span><input value={row.key} onChange={event => onChange(swap(rows, index, { ...row, key: event.target.value }))} /></label>
          <label><span>Ledger name</span><input value={row.name} onChange={event => onChange(swap(rows, index, { ...row, name: event.target.value }))} /></label>
          <button type="button" className="btn" onClick={() => onChange(rows.filter((_, i) => i !== index))}>Remove line</button>
        </div>
      ))}
      <button type="button" className="btn" onClick={() => onChange([...rows, { key: '', name: '' }])}>Add line</button>
    </div>
  )
}

export function FinanceSettingsSection({ settings, save, notify, roles }: SectionProps) {
  const roleName = (id: string) => roles.find(role => role.id === id)?.label ?? id
  const entities = settings.entities
  const roleOptions = ['admin', ...roles.map(role => role.id).filter(id => id !== 'admin' && id !== 'gre-desk')]
  const entityIds = entities.map(entity => entity.id)
  const { draft, setDraft, dirty } = useDraft(draftOf(settings.finance, settings.permissions.financeRoles))
  const [tab, setTab] = useState<TabId>('roles')
  const errors = draftErrors(draft, entityIds)
  const update: Update = change => setDraft(change(draft))

  const setAccount = (index: number, next: AccountDraft) => update(d => ({ ...d, accounts: swap(d.accounts, index, next) }))
  const setFormat = (index: number, next: FormatDraft) => update(d => ({ ...d, formats: swap(d.formats, index, next) }))
  const ledger = (change: Partial<FinanceDraft['ledger']>) => update(d => ({ ...d, ledger: { ...d.ledger, ...change } }))
  const refund = (change: Partial<FinanceDraft['refund']>) => update(d => ({ ...d, refund: { ...d.refund, ...change } }))
  const budget = (change: Partial<FinanceDraft['budget']>) => update(d => ({ ...d, budget: { ...d.budget, ...change } }))

  return (
    <SectionFrame
      title="Finance"
      hint="Who can do what in finance, GST and TDS rules, bank accounts and statement formats, the ledger names used in Tally and Zoho exports, budgets, refunds and forecasts. Confirm GST and TDS rates with your CA."
      dirty={dirty} errors={errors}
      onSave={() => { save(current => ({ ...current, finance: settingsOf(draft), permissions: { ...current.permissions, financeRoles: accessOf(draft) } })); notify('Saved') }}
      onReset={() => setDraft(draftOf(DEFAULT_FINANCE))}
    >
      <Tabs label="Finance settings" tabs={TABS.map(({ id, label }) => ({ id, label }))} active={tab} onChange={setTab} />

      {tab === 'roles' && (
        <div>
          <p className="hr-muted">Admin can always do everything. First choose who can open finance at all, then tick which of those may do each thing.</p>
          <RoleChecks label="Can open finance" value={draft.access} roleName={roleName} lockAdmin options={roleOptions}
            onChange={access => update(d => ({ ...d, access }))} />
          {FINANCE_ROLE_KEYS.map(key => (
            <RoleChecks key={key} label={ROLE_KEY_LABELS[key]} value={draft.roles[key]} roleName={roleName} lockAdmin options={roleOptions}
              onChange={value => update(d => ({ ...d, roles: { ...d.roles, [key]: value } }))} />
          ))}
        </div>
      )}

      {tab === 'tax' && (
        <div>
          <h3>GST by track</h3>
          <p className="hr-muted">Schedule row amounts are before GST. Land (ATS) is exempt by default; construction (ATB) adds GST on top.</p>
          <div className="cset-grid">
            <TextField label="Home state" value={draft.homeState} onChange={homeState => update(d => ({ ...d, homeState }))} />
            <RuleFields label={TRACK_LABELS.ats} rule={draft.trackAts} onChange={trackAts => update(d => ({ ...d, trackAts }))} />
            <RuleFields label={TRACK_LABELS.atb} rule={draft.trackAtb} onChange={trackAtb => update(d => ({ ...d, trackAtb }))} />
            <RuleFields label="Charges (maintenance, registration help and the like)" rule={draft.chargeTax} onChange={chargeTax => update(d => ({ ...d, chargeTax }))} />
          </div>
          <h3>GST for a particular schedule row</h3>
          <p className="hr-muted">A row listed here uses its own rule instead of its track's.</p>
          {draft.rowTax.map((row, index) => (
            <div key={index} className="cset-grid">
              <TextField label="Schedule row key" value={row.key} onChange={key => update(d => ({ ...d, rowTax: swap(d.rowTax, index, { ...row, key }) }))} />
              <RuleFields label="Rule" rule={row} onChange={rule => update(d => ({ ...d, rowTax: swap(d.rowTax, index, { ...rule, key: row.key }) }))} />
              <button type="button" className="btn" onClick={() => update(d => ({ ...d, rowTax: d.rowTax.filter((_, i) => i !== index) }))}>Remove row rule</button>
            </div>
          ))}
          <button type="button" className="btn" onClick={() => update(d => ({ ...d, rowTax: [...d.rowTax, { key: '', mode: 'exclusive', rate: '18' }] }))}>Add row rule</button>
          <h3>TDS sections</h3>
          <p className="hr-muted">Rates in %, thresholds in rupees. A section you stop using is archived, not deleted.</p>
          {draft.tds.map((row, index) => {
            const set = (next: Partial<typeof row>) => update(d => ({ ...d, tds: swap(d.tds, index, { ...row, ...next }) }))
            return (
              <div key={index} className={`cset-grid${row.active ? '' : ' hr-muted'}`}>
                <TextField label="Section" value={row.id} onChange={id => set({ id })} />
                <TextField label="Label" value={row.label} onChange={label => set({ label })} />
                <TextField label="Rate, individuals (%)" value={row.individual} onChange={individual => set({ individual })} />
                <TextField label="Rate, companies (%)" value={row.company} onChange={company => set({ company })} />
                <TextField label="Single payment threshold (₹)" value={row.single} onChange={single => set({ single })} />
                <TextField label="Yearly threshold (₹)" value={row.annual} onChange={annual => set({ annual })} />
                <button type="button" className="btn" onClick={() => set({ active: !row.active })}>{row.active ? 'Archive' : 'Restore'}</button>
              </div>
            )
          })}
          <button type="button" className="btn" onClick={() => update(d => ({ ...d, tds: [...d.tds, { id: '', label: '', individual: '', company: '', single: '0', annual: '0', active: true }] }))}>Add TDS section</button>
        </div>
      )}

      {tab === 'accounts' && (
        <div>
          <p className="hr-muted">Bank accounts receipts and payments are booked against. Show the bank name and last four digits only. An account you stop using is archived, not deleted.</p>
          {draft.accounts.map((account, index) => (
            <div key={account.id} className={`cset-grid${account.archived ? ' hr-muted' : ''}`}>
              <TextField label="Account name" value={account.label} onChange={label => setAccount(index, { ...account, label })} />
              <label><span>Company</span>
                <select value={account.entityId} onChange={event => setAccount(index, { ...account, entityId: event.target.value })}>
                  <option value="">Choose…</option>
                  {entities.map(entity => <option key={entity.id} value={entity.id}>{entity.name}</option>)}
                  {account.entityId && !entityIds.includes(account.entityId) && <option value={account.entityId}>{account.entityId}</option>}
                </select>
              </label>
              <TextField label="Last four digits" value={account.last4} onChange={last4 => setAccount(index, { ...account, last4 })} />
              <TextField label="Opening balance (₹)" hint="Optional. Pre-fills the cash flow forecast. A minus sign means overdrawn." value={account.openingBalance} onChange={openingBalance => setAccount(index, { ...account, openingBalance })} />
              <TextField label="Opening balance as of" type="date" value={account.openingAsOf} onChange={openingAsOf => setAccount(index, { ...account, openingAsOf })} />
              <fieldset>
                <legend>Tracks</legend>
                {(['ats', 'atb'] as TrackKey[]).map(track => (
                  <label key={track} className="hr-check">
                    <input type="checkbox" checked={account.tracks.includes(track)} onChange={event => setAccount(index, { ...account, tracks: event.target.checked ? [...account.tracks, track] : account.tracks.filter(item => item !== track) })} /> {TRACK_LABELS[track]}
                  </label>
                ))}
              </fieldset>
              <button type="button" className="btn" onClick={() => setAccount(index, { ...account, archived: !account.archived })}>{account.archived ? 'Restore' : 'Archive'}</button>
            </div>
          ))}
          <button type="button" className="btn" onClick={() => update(d => ({ ...d, accounts: [...d.accounts, { id: nextId('acct', d.accounts.map(a => a.id)), label: '', entityId: entityIds.length === 1 ? entityIds[0] : '', last4: '', tracks: ['ats', 'atb'], archived: false, openingBalance: '', openingAsOf: '' }] }))}>Add bank account</button>
        </div>
      )}

      {tab === 'formats' && (
        <div>
          <p className="hr-muted">How to read each bank's statement file. Column numbers start at 0 for the first column. Give a debit column, a credit column, or both. A format you stop using is archived, not deleted.</p>
          {draft.formats.map((format, index) => {
            const set = (next: Partial<FormatDraft>) => setFormat(index, { ...format, ...next })
            return (
              <div key={format.id} className={`cset-grid${format.archived ? ' hr-muted' : ''}`}>
                <TextField label="Format name" value={format.label} onChange={label => set({ label })} />
                <TextField label="Rows to skip at the top" value={format.skipRows} onChange={skipRows => set({ skipRows })} />
                <TextField label="Date column" value={format.dateCol} onChange={dateCol => set({ dateCol })} />
                <label><span>Date format</span>
                  <select value={format.dateFormat} onChange={event => set({ dateFormat: event.target.value as DateFormat })}>{DATE_FORMATS.map(item => <option key={item} value={item}>{item}</option>)}</select>
                </label>
                <TextField label="Narration column" value={format.narrationCol} onChange={narrationCol => set({ narrationCol })} />
                <TextField label="Reference column (optional)" value={format.refCol} onChange={refCol => set({ refCol })} />
                <TextField label="Debit column" value={format.debitCol} onChange={debitCol => set({ debitCol })} />
                <TextField label="Credit column" value={format.creditCol} onChange={creditCol => set({ creditCol })} />
                <TextField label="Balance column (optional)" value={format.balanceCol} onChange={balanceCol => set({ balanceCol })} />
                <button type="button" className="btn" onClick={() => set({ archived: !format.archived })}>{format.archived ? 'Restore' : 'Archive'}</button>
              </div>
            )
          })}
          <button type="button" className="btn" onClick={() => update(d => ({ ...d, formats: [...d.formats, { id: nextId('fmt', d.formats.map(f => f.id)), label: '', skipRows: '0', dateCol: '0', dateFormat: 'DD/MM/YYYY', narrationCol: '1', refCol: '', debitCol: '', creditCol: '', balanceCol: '', archived: false }] }))}>Add bank format</button>
        </div>
      )}

      {tab === 'ledger' && (
        <div>
          <p className="hr-muted">Ledger names written into the Tally Prime XML and Zoho Books CSV exports. They must match the names in your books. A name cannot start with = + - @.</p>
          <div className="cset-grid">
            <TextField label="Customer ledger pattern" hint="Use {name} for the customer" value={draft.ledger.customerPattern} onChange={customerPattern => ledger({ customerPattern })} />
            <TextField label="Vendor ledger pattern" hint="Use {name} for the vendor" value={draft.ledger.vendorPattern} onChange={vendorPattern => ledger({ vendorPattern })} />
            <TextField label="GST output ledger" value={draft.ledger.gstOutput} onChange={gstOutput => ledger({ gstOutput })} />
            <TextField label="GST input ledger" value={draft.ledger.gstInput} onChange={gstInput => ledger({ gstInput })} />
            <TextField label="TDS receivable ledger" value={draft.ledger.tdsReceivable} onChange={tdsReceivable => ledger({ tdsReceivable })} />
            <TextField label="Commission ledger" value={draft.ledger.commission} onChange={commission => ledger({ commission })} />
            <TextField label="Refunds ledger" value={draft.ledger.refunds} onChange={refunds => ledger({ refunds })} />
            <TextField label="Forfeiture ledger" value={draft.ledger.forfeiture} onChange={forfeiture => ledger({ forfeiture })} />
          </div>
          <NameRows title="Bank ledger by payment mode" hint="For example cash, cheque, upi, bank-transfer." keyLabel="Payment mode" rows={draft.ledger.bankByMode} onChange={bankByMode => ledger({ bankByMode })} />
          <NameRows title="TDS payable ledger by section" hint="One line per TDS section, for example 194C." keyLabel="TDS section" rows={draft.ledger.tdsPayable} onChange={tdsPayable => ledger({ tdsPayable })} />
          <NameRows title="Expense ledger by head" hint="One line per expense head." keyLabel="Expense head" rows={draft.ledger.expenseByHead} onChange={expenseByHead => ledger({ expenseByHead })} />
        </div>
      )}

      {tab === 'budget' && (
        <div className="cset-grid">
          <label><span>Budget period</span>
            <select value={draft.budget.period} onChange={event => budget({ period: event.target.value as FinanceDraft['budget']['period'] })}>
              <option value="year">Financial year</option><option value="quarter">Quarter</option><option value="month">Month</option>
            </select>
          </label>
          <label><span>When a spend goes over budget</span>
            <select value={draft.budget.overBudget} onChange={event => budget({ overBudget: event.target.value as FinanceDraft['budget']['overBudget'] })}>
              <option value="flag">Flag it and notify</option><option value="approval">Needs approval</option><option value="block">Block it</option>
            </select>
          </label>
          <label><span>Warn at % used</span><input inputMode="decimal" value={draft.budget.warn} onChange={event => budget({ warn: event.target.value })} /><span className="hr-muted">A budget line shows as near its limit from this share. Over 100% is always shown as over.</span></label>
          <RoleChecks label="Roles notified" value={draft.budget.notify} onChange={notify => budget({ notify })} roleName={roleName} lockAdmin={false} options={roleOptions} />
        </div>
      )}

      {tab === 'refund' && (
        <div>
          <div className="cset-grid">
            <label><span>How the cancellation charge is worked out</span>
              <select value={draft.refund.kind} onChange={event => refund({ kind: event.target.value as FinanceDraft['refund']['kind'], value: '0' })}>
                <option value="by-stage">By booking stage</option><option value="percent">A percentage of the amount received</option>
                <option value="fixed">A fixed amount</option><option value="token-forfeit">Forfeit the token amount</option>
              </select>
            </label>
            {draft.refund.kind !== 'by-stage' && <TextField label={draft.refund.kind === 'percent' ? 'Charge (%)' : draft.refund.kind === 'fixed' ? 'Charge (₹)' : 'Token forfeited (₹)'} value={draft.refund.value} onChange={value => refund({ value })} />}
            <label className="hr-check"><input type="checkbox" checked={draft.refund.refundTds} onChange={event => refund({ refundTds: event.target.checked })} /> Refund the TDS deducted as well (default: off)</label>
          </div>
          {draft.refund.kind === 'by-stage' && (
            <div>
              <p className="hr-muted">Share of the amount received that is kept as the charge when the booking is cancelled at each stage.</p>
              {draft.refund.byStage.map((item, index) => (
                <div key={index} className="cset-grid">
                  <TextField label="Stage" value={item.stageKey} onChange={stageKey => refund({ byStage: swap(draft.refund.byStage, index, { ...item, stageKey }) })} />
                  <TextField label="Charge kept (%)" value={item.charge} onChange={charge => refund({ byStage: swap(draft.refund.byStage, index, { ...item, charge }) })} />
                  <button type="button" className="btn" onClick={() => refund({ byStage: draft.refund.byStage.filter((_, i) => i !== index) })}>Remove stage</button>
                </div>
              ))}
              <button type="button" className="btn" onClick={() => refund({ byStage: [...draft.refund.byStage, { stageKey: '', charge: '0' }] })}>Add stage</button>
            </div>
          )}
        </div>
      )}

      {tab === 'cash' && (
        <div className="cset-grid">
          <TextField label="Cash forecast: months ahead (1 to 36)" value={draft.horizon} onChange={horizon => update(d => ({ ...d, horizon }))} />
          <label><span>Profitability revenue is counted from</span>
            <select value={draft.profit.revenueBasis} onChange={event => update(d => ({ ...d, profit: { ...d.profit, revenueBasis: event.target.value as FinanceDraft['profit']['revenueBasis'] } }))}>
              <option value="agreement">Agreement value</option><option value="receipts">Receipts</option>
            </select>
          </label>
          <label><span>Shared costs are split by</span>
            <select value={draft.profit.costAlloc} onChange={event => update(d => ({ ...d, profit: { ...d.profit, costAlloc: event.target.value as FinanceDraft['profit']['costAlloc'] } }))}>
              <option value="bua">Built-up area</option><option value="equal">Equally per unit</option><option value="saleValue">Sale value</option><option value="none">Not split</option>
            </select>
          </label>
        </div>
      )}
    </SectionFrame>
  )
}
