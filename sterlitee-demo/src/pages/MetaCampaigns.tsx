import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Copy, Eye, Pause, Pencil, Play, Plus, RefreshCw } from 'lucide-react'
import { MetaConfirm } from '../components/MetaConfirm'
import { MetaWizard } from './MetaWizard'
import { friendlyMetaError, stripErrorCode } from '../crm/metaClient'
import {
  APPROVALS_HASH, PREVIEW_FORMATS, RANGES, duplicateCampaign, duplicateOutcome, isSafePreviewSrc, loadPreview, type PreviewFormat, budgetField, budgetText, changeBudget, changeSpendCap, changeStatus, flattenTree, healthIssues, isPreview, loadHealth, loadTree, moneyText,
  outcomeOf, parseRupees, rupees, verdictKind, type AccountHealth, type ChangeResult, type FlatRow, type MetaTree, type TreeRange, type VerdictKind,
} from '../crm/metaCampaignsClient'
import { Chip, SkeletonRows } from '../ui'
import { LoadError } from '../ui/LoadError'
import { Dialog } from '../ui/Dialog'
import { Badge } from '../ui/Badge'
import { EmptyState } from '../ui/EmptyState'
import { Segmented } from '../ui/Segmented'
import '../styles/pages.css'

type Pending = { id: string; title: string; what: string; before: string; after: string; money: string; verdict: VerdictKind; run: (confirm: boolean) => Promise<unknown> }
type Edit = { row: FlatRow; value: string }
type PreviewState = { adId: string; name: string; format: PreviewFormat; src: string | null | undefined; error: string }

const LEVEL_LABEL = { campaign: 'campaign', adset: 'ad set', ad: 'ad' } as const

// A callable error carries the server's plain message; fall back to the shared wording.
const errorText = (error: unknown) => {
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message.trim() && !/^functions\//.test(message) ? stripErrorCode(message) : friendlyMetaError(error)
}

export function MetaCampaigns({ notify, isAdmin = false }: { notify: (message: string) => void; isAdmin?: boolean }) {
  const [range, setRange] = useState<TreeRange>('7d')
  const [tree, setTree] = useState<MetaTree | null>(null)
  const [health, setHealth] = useState<AccountHealth | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState({ message: '' })
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const [edit, setEdit] = useState<Edit | null>(null)
  const [waiting, setWaiting] = useState<ReadonlySet<string>>(new Set())
  const [capText, setCapText] = useState('')
  const [wizard, setWizard] = useState(false)
  const [preview, setPreview] = useState<PreviewState | null>(null)
  const previewAd = preview?.adId
  const previewFormat = preview?.format
  useEffect(() => {
    if (!previewAd || !previewFormat) return
    let current = true
    loadPreview(previewAd, previewFormat)
      .then(result => { if (current) setPreview(open => (open ? { ...open, src: result.src, error: '' } : open)) })
      .catch(error => { if (current) setPreview(open => (open ? { ...open, src: null, error: errorText(error) } : open)) })
    return () => { current = false }
  }, [previewAd, previewFormat])

  const refresh = useCallback(async (which: TreeRange) => {
    setState('loading')
    try {
      const [nextTree, nextHealth] = await Promise.all([loadTree(which), loadHealth().catch(() => null)])
      setTree(nextTree)
      setHealth(nextHealth)
      setState('ready')
    } catch (error) {
      const text = errorText(error)
      notify(text)
      setLoadError({ message: `Couldn't load the campaigns. ${text}` })
      setState('error')
    }
  }, [notify])
  useEffect(() => { void refresh(range) }, [refresh, range])

  const toggle = (id: string) => setExpanded(current => { const next = new Set(current); if (!next.delete(id)) next.add(id); return next })

  // Step 1 of every change: ask the server what it would do, without confirm.
  const review = async (draft: Omit<Pending, 'money' | 'verdict'>) => {
    if (busy) return
    setBusy(true)
    try {
      const data = await draft.run(false)
      if (isPreview(data)) setPending({ ...draft, money: moneyText(data.money), verdict: verdictKind(data.verdict) })
      else report(data as ChangeResult, draft.id)
    } catch (error) {
      notify(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  const report = (data: ChangeResult | { applied: boolean } | { campaignId: string; warning?: string }, rowId?: string) => {
    if ('campaignId' in data) {
      notify(duplicateOutcome(data))
      void refresh(range)
      return
    }
    if ('applied' in data) {
      notify(data.applied ? 'Account spending cap updated' : 'The spending cap was not changed')
      void refresh(range)
      return
    }
    const outcome = outcomeOf(data)
    notify(outcome.text)
    if (outcome.kind === 'pending' && rowId) setWaiting(current => new Set(current).add(rowId))
    if (outcome.kind === 'applied' || outcome.kind === 'stale' || outcome.kind === 'unchanged') void refresh(range)
  }

  // Step 2: the same call again with confirm.
  const applyPending = async () => {
    if (!pending || busy) return
    setBusy(true)
    try {
      report((await pending.run(true)) as ChangeResult, pending.id)
    } catch (error) {
      notify(errorText(error))
    } finally {
      setBusy(false)
      setPending(null)
    }
  }

  const toggleStatus = (row: FlatRow) => {
    const next = row.node.status === 'ACTIVE' ? 'PAUSED' : 'ACTIVE'
    const change = { level: row.level, id: row.node.id, status: next, expectedBefore: row.node.status } as const
    void review({ id: row.node.id, title: next === 'PAUSED' ? 'Pause' : 'Resume', what: `${next === 'PAUSED' ? 'Pause' : 'Resume'} ${LEVEL_LABEL[row.level]} "${row.node.name}"`, before: row.node.status, after: next, run: go => changeStatus(change, go) })
  }

  const duplicate = (row: FlatRow) => {
    void review({ id: row.node.id, title: 'Duplicate campaign', what: `Duplicate campaign "${row.node.name}"`, before: row.node.name, after: `${row.node.name} (copy)`, run: go => duplicateCampaign(row.node.id, go) })
  }

  const reviewBudget = () => {
    if (!edit) return
    const target = budgetField(edit.row.node)
    const amount = parseRupees(edit.value)
    const { row } = edit
    const level = row.level
    if (!target || amount === null || level === 'ad') return
    const change = { level, id: row.node.id, field: target.field, amount, expectedBefore: target.current } as const
    const unit = target.field === 'daily_budget' ? '/day' : ' lifetime'
    setEdit(null)
    void review({ id: row.node.id, title: 'Change budget', what: `Change the budget of ${LEVEL_LABEL[row.level]} "${row.node.name}"`, before: `${rupees(target.current)}${unit}`, after: `${rupees(amount)}${unit}`, run: go => changeBudget(change, go) })
  }

  const capAmount = capText.trim() === '0' ? 0 : parseRupees(capText)
  const reviewCap = () => {
    if (capAmount === null) return
    void review({ id: 'cap', title: 'Account spending cap', what: capAmount === 0 ? 'Remove the account spending cap' : 'Set the account spending cap', before: health?.spendCap ? rupees(health.spendCap) : 'No cap', after: capAmount === 0 ? 'No cap' : rupees(capAmount), run: go => changeSpendCap(capAmount, go) })
  }

  const rows = tree ? flattenTree(tree.campaigns, expanded) : []
  const issues = healthIssues(health)
  const editTarget = edit ? budgetField(edit.row.node) : null
  const editAmount = edit ? parseRupees(edit.value) : null

  return (
    <div className="pad">
      {issues.map(issue => (
        <p key={issue.text} className="login-err" role="alert">{issue.text} <a href={issue.href} target="_blank" rel="noreferrer">{issue.linkText}</a></p>
      ))}
      <div className="cl-filters">
        <Segmented label="Date range" disabled={busy} value={range} onChange={setRange} options={RANGES.map(item => ({ id: item.id, label: item.label }))} />
        <button className="btn" disabled={busy || state === 'loading'} onClick={() => void refresh(range)}><RefreshCw size={14} />Refresh</button>
        <button className="btn pri" disabled={busy} onClick={() => setWizard(true)}><Plus size={14} />New lead campaign</button>
      </div>
      {isAdmin && health && (
        <div className="card" style={{ padding: 12, marginBottom: 12 }}>
          <b>Account spending cap</b>
          <p className="muted">{health.spendCap ? `Meta stops all ads at ${rupees(health.spendCap)} (spent so far ${rupees(health.amountSpent)}).` : 'No cap is set. Meta alerts lag by a few hours, so the cap is the only hard limit.'}</p>
          <div className="cl-filters">
            <label className="in"><span>New cap (₹, 0 removes it)</span><input inputMode="numeric" value={capText} onChange={event => setCapText(event.target.value)} /></label>
            <button className="btn" disabled={busy || capAmount === null} onClick={reviewCap}>Review</button>
          </div>
        </div>
      )}
      {state === 'loading' && <SkeletonRows label="Loading campaigns" />}
      {state === 'error' && <LoadError message={loadError.message} onRetry={() => void refresh(range)} />}
      {state === 'ready' && !rows.length && <EmptyState message="No campaigns yet. Create one with New lead campaign." />}
      {state === 'ready' && rows.length > 0 && (
        <div className="tbl-wrap">
          <table className="tbl small">
            <thead><tr><th>Name</th><th>Status</th><th>Budget</th><th>Spend</th><th>Leads</th><th>CPL</th><th>Actions</th></tr></thead>
            <tbody>{rows.map(row => {
              const { node } = row
              const canToggle = node.status === 'ACTIVE' || node.status === 'PAUSED'
              return (
                <tr key={node.id}>
                  <td style={{ paddingLeft: 8 + row.depth * 20 }}>
                    {row.expandable
                      ? <button className="ico" aria-label={`${row.open ? 'Collapse' : 'Expand'} ${node.name}`} aria-expanded={row.open} onClick={() => toggle(node.id)}>{row.open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
                      : <span style={{ display: 'inline-block', width: 22 }} />}
                    {node.name || node.id}
                  </td>
                  <td><Chip v={node.effectiveStatus || node.status} />{waiting.has(node.id) && <> <a href={APPROVALS_HASH}><Badge color="orange">Waiting for approval</Badge></a></>}</td>
                  <td>{budgetText(node)}</td>
                  <td>{rupees(node.spend)}</td>
                  <td>{node.leads}</td>
                  <td>{rupees(node.cpl)}</td>
                  <td>
                    {canToggle && <button className="btn" disabled={busy} aria-label={`${node.status === 'ACTIVE' ? 'Pause' : 'Resume'} ${node.name}`} onClick={() => toggleStatus(row)}>{node.status === 'ACTIVE' ? <><Pause size={14} />Pause</> : <><Play size={14} />Resume</>}</button>}
                    {(row.level === 'ad' || row.level === 'campaign' || budgetField(node)) && (
                      <details className="more-menu"><summary className="btn" aria-label={`More actions for ${node.name}`}>More</summary>
                        <div className="more-list">
                          {row.level === 'ad' && <button className="btn" disabled={busy} aria-label={`Preview ${node.name}`} onClick={() => setPreview({ adId: node.id, name: node.name, format: 'MOBILE_FEED_STANDARD', src: undefined, error: '' })}><Eye size={14} />Preview</button>}
                          {row.level === 'campaign' && <button className="btn" disabled={busy} aria-label={`Duplicate ${node.name}`} onClick={() => duplicate(row)}><Copy size={14} />Duplicate</button>}
                          {row.level !== 'ad' && budgetField(node) && <button className="btn" disabled={busy} aria-label={`Edit budget of ${node.name}`} onClick={() => setEdit({ row, value: String(budgetField(node)!.current) })}><Pencil size={14} />Budget</button>}
                        </div>
                      </details>
                    )}
                  </td>
                </tr>
              )
            })}</tbody>
          </table>
        </div>
      )}
      {edit && editTarget && (
        <Dialog title="Change budget" onClose={() => setEdit(null)} footer={<><button type="button" className="btn" onClick={() => setEdit(null)}>Cancel</button><button type="button" className="btn pri" disabled={editAmount === null} onClick={reviewBudget}>Review</button></>}>
          <p>{edit.row.node.name}</p>
          <p className="muted">Current {rupees(editTarget.current)} {editTarget.field === 'daily_budget' ? 'per day' : 'lifetime'}</p>
          <label className="in"><span>New {editTarget.field === 'daily_budget' ? 'daily' : 'lifetime'} budget (₹)</span>
            <input autoFocus inputMode="numeric" value={edit.value} onChange={event => setEdit({ ...edit, value: event.target.value })} />
          </label>
          {editAmount === null && <em className="err">Enter a whole rupee amount above 0.</em>}
          {editAmount !== null && <p role="status"><b>New {rupees(editAmount)}</b> ({editAmount >= editTarget.current ? '+' : '-'} {rupees(Math.abs(editAmount - editTarget.current))})</p>}
        </Dialog>
      )}
      {wizard && <MetaWizard notify={notify} isAdmin={isAdmin} onClose={() => setWizard(false)} onDone={() => { setWizard(false); void refresh(range) }} />}
      {preview && (
        <Dialog title={`Preview: ${preview.name}`} size="wide" dirty={false} onClose={() => setPreview(null)}>
          <Segmented label="Preview format" value={preview.format} onChange={format => { if (format !== preview.format) setPreview({ ...preview, format, src: undefined, error: '' }) }} options={PREVIEW_FORMATS.map(item => ({ id: item.id, label: item.label }))} />
          {preview.src === undefined && <SkeletonRows rows={3} label="Loading preview" />}
          {preview.src !== undefined && isSafePreviewSrc(preview.src) && <iframe title={`Preview of ${preview.name}`} src={preview.src} sandbox="allow-scripts allow-same-origin" referrerPolicy="no-referrer" style={{ width: '100%', height: 560, border: 0 }} />}
          {preview.src !== undefined && !isSafePreviewSrc(preview.src) && <p className="muted" role="status">{preview.error || "Preview isn't available for this ad."}</p>}
        </Dialog>
      )}
      {pending && <MetaConfirm title={pending.title} what={pending.what} before={pending.before} after={pending.after} moneyText={pending.money} verdict={pending.verdict} busy={busy} onConfirm={() => void applyPending()} onCancel={() => setPending(null)} />}
    </div>
  )
}
