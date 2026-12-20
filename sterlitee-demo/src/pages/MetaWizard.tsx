import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { collection, onSnapshot, query, where } from 'firebase/firestore'
import { ConfirmDialog, Dialog } from '../ui/Dialog'
import '../styles/pages.css'
import { MetaConfirm } from '../components/MetaConfirm'
import { auth, db } from '../firebase'
import { useCrmSettings } from '../crm/crmSettings'
import { friendlyMetaError, listForms, type MetaForm } from '../crm/metaClient'
import { moneyText, verdictKind, type VerdictKind } from '../crm/metaCampaignsClient'
import {
  HOUSING_NOTICE, STEPS, budgetSummary, allStepErrors, buildCampaign, buildPayload, discardBuild, estimateText, imageProblem, initialWizard, isPublishPreview, isAwaitingApproval, isProcessing, isStuck, isUnfinished, loadEstimate, refreshBuild, refreshText,
  publishBuild, publishOutcome, resumeBuild, toBuildDoc, uploadImage, validateStep, type BuildDoc, type Estimate, type WizardState, type WizardStep,
} from '../crm/metaCreateClient'

type Phase = WizardStep | 'review' | 'publish'
type Pending = { money: string; verdict: VerdictKind }

const errorText = (error: unknown) => {
  const message = (error as { message?: unknown } | null)?.message
  return typeof message === 'string' && message.trim() && !/^functions\//.test(message) ? message : friendlyMetaError(error)
}

const readBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => resolve(String(reader.result))
  reader.onerror = () => reject(new Error('Could not read the image.'))
  reader.readAsDataURL(file)
})

export function MetaWizard({ notify, isAdmin, onClose, onDone }: { notify: (message: string) => void; isAdmin: boolean; onClose: () => void; onDone: () => void }) {
  const defaults = useCrmSettings().metaManage.campaign
  const [state, setState] = useState<WizardState>(() => initialWizard(defaults))
  const [phase, setPhase] = useState<Phase>('campaign')
  const [forms, setForms] = useState<MetaForm[]>([])
  const [estimate, setEstimate] = useState<Estimate | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [buildId, setBuildId] = useState('')
  const [warnings, setWarnings] = useState<string[]>([])
  const [pending, setPending] = useState<Pending | null>(null)
  const [unfinished, setUnfinished] = useState<BuildDoc[]>([])
  const working = useRef(false)
  const [discarding, setDiscarding] = useState<BuildDoc | null>(null)
  const [checked, setChecked] = useState<Record<string, string>>({})
  const set = (changes: Partial<WizardState>) => setState(current => ({ ...current, ...changes }))

  useEffect(() => { listForms().then(setForms).catch(() => undefined) }, [])
  useEffect(() => {
    const email = auth.currentUser?.email
    if (!email) return undefined
    return onSnapshot(query(collection(db, 'meta_builds'), where('by', '==', email)), snap => setUnfinished(snap.docs.map(item => toBuildDoc(item.id, item.data())).filter(item => isUnfinished(item.status) || isAwaitingApproval(item.status) || isProcessing(item.status))), () => undefined)
  }, [])
  useEffect(() => {
    if (phase !== 'audience') return
    const lat = Number(state.lat)
    const lng = Number(state.lng)
    const radius = Number(state.radiusKm)
    if (state.lat === '' || state.lng === '' || !(radius >= 1 && radius <= 80)) { setEstimate(null); return }
    let current = true
    const timer = setTimeout(() => { void loadEstimate(lat, lng, radius).then(result => { if (current) setEstimate(result) }) }, 600)
    return () => { current = false; clearTimeout(timer) }
  }, [phase, state.lat, state.lng, state.radiusKm])

  const index = STEPS.findIndex(step => step.id === phase)
  const stepErrors = phase === 'campaign' || phase === 'audience' || phase === 'ad' ? validateStep(phase, state, defaults, new Date()) : phase === 'review' ? allStepErrors(state, defaults, new Date()) : []
  const go = (by: -1 | 1) => { setError(''); setPhase(STEPS[index + by].id) }

  const pickImage = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    const problem = imageProblem(file)
    if (problem) { setError(problem); return }
    setBusy(true)
    setError('')
    try {
      const dataUrl = await readBase64(file)
      const result = await uploadImage(dataUrl, file.name)
      set({ imageHash: result.hash, imageUrl: dataUrl, imageName: file.name })
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const finishBuild = (result: { buildId: string; warnings?: string[] }) => {
    setBuildId(result.buildId)
    setWarnings(Array.isArray(result.warnings) ? result.warnings : [])
    setPhase('publish')
  }
  const build = async () => {
    if (busy || working.current || allStepErrors(state, defaults, new Date()).length) return
    working.current = true
    setBusy(true)
    setError('')
    try {
      finishBuild(await buildCampaign(buildPayload(state)))
      notify('Campaign created on Meta, paused')
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  const resume = async (item: BuildDoc) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      finishBuild(item.status === 'built' || item.status === 'publishing' ? { buildId: item.id } : await resumeBuild(item.id))
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }
  const discard = async (item: BuildDoc) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await discardBuild(item.id)
      notify('Build discarded')
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const checkStatus = async (item: BuildDoc) => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const { status } = await refreshBuild(item.id)
      setChecked(current => ({ ...current, [item.id]: refreshText(status) }))
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      setBusy(false)
    }
  }

  const reviewPublish = async () => {
    if (busy || working.current) return
    working.current = true
    setBusy(true)
    setError('')
    try {
      const data = await publishBuild(buildId, false)
      if (isPublishPreview(data)) setPending({ money: moneyText(data.money), verdict: verdictKind(data.verdict) })
      else report(data)
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      working.current = false
      setBusy(false)
    }
  }
  const report = (data: { result: string }) => {
    const outcome = publishOutcome(data)
    notify(outcome.text)
    if (outcome.kind === 'failed') { setError(outcome.text); return }
    onDone()
  }
  const confirmPublish = async () => {
    if (busy || working.current) return
    working.current = true
    setBusy(true)
    try {
      report(await publishBuild(buildId, true) as { result: string })
    } catch (failure) {
      setError(errorText(failure))
    } finally {
      working.current = false
      setBusy(false)
      setPending(null)
    }
  }

  const summary = budgetSummary(state)
  const footer = (<>
    {phase === 'publish'
      ? <button type="button" className="btn" disabled={busy} onClick={onClose}>Leave paused</button>
      : <button type="button" className="btn" disabled={busy} onClick={() => (index === 0 ? onClose() : go(-1))}>{index === 0 ? 'Cancel' : 'Back'}</button>}
    {(phase === 'campaign' || phase === 'audience' || phase === 'ad') && <button type="button" className="btn pri" disabled={busy || stepErrors.length > 0} onClick={() => go(1)}>Next</button>}
    {phase === 'review' && <button type="button" className="btn pri" disabled={busy || stepErrors.length > 0} onClick={() => void build()}>{busy ? 'Creating…' : 'Create on Meta (paused)'}</button>}
    {phase === 'publish' && <button type="button" className="btn pri" disabled={busy} onClick={() => void reviewPublish()}>{isAdmin ? 'Publish' : 'Send for approval'}</button>}
  </>)
  return (
    <>
    <Dialog title="New lead campaign" size="wide" bodyClass="" busy={busy} dirty={phase !== 'publish' && JSON.stringify(state) !== JSON.stringify(initialWizard(defaults))} onClose={onClose} footer={footer}>

          <ol className="steps" aria-label="Steps">{STEPS.map((step, position) => <li key={step.id} aria-current={phase === step.id ? 'step' : undefined}>{position + 1}. {step.label}</li>)}</ol>
          {phase === 'campaign' && unfinished.length > 0 && (
            <div className="note" role="status">
              <b>Unfinished campaigns</b>
              {unfinished.map(item => (
                <div key={item.id} className="acts">
                  <span>{item.campaignName} ({item.status === 'built' ? 'created, not published' : item.status === 'pending-approval' ? 'waiting for approval' : item.status}{item.error ? `: ${item.error}` : ''})</span>
                  {isProcessing(item.status) && !isStuck(item, new Date())
                    ? <span role="status">Processing…</span>
                    : item.status === 'pending-approval'
                    ? <button className="btn" disabled={busy} onClick={() => void checkStatus(item)}>Check status</button>
                    : <><button className="btn" disabled={busy} onClick={() => void resume(item)}>{item.status === 'built' || item.status === 'publishing' ? 'Continue to publish' : 'Resume'}</button>
                      <button className="btn" disabled={busy} onClick={() => setDiscarding(item)}>Discard</button></>}
                  {checked[item.id] && <span role="status">{checked[item.id]}</span>}
                </div>
              ))}
            </div>
          )}
          <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0, display: 'contents' }}>
            {phase === 'campaign' && (
              <>
                <p className="hr-muted">{HOUSING_NOTICE}</p>
                <label className="in"><span>Campaign name</span><input autoFocus maxLength={200} value={state.campaignName} onChange={event => set({ campaignName: event.target.value })} /></label>
              </>
            )}
            {phase === 'audience' && (
              <>
                <div className="cset-grid">
                  <label className="in"><span>Budget type</span>
                    <select value={state.budgetKind} onChange={event => set({ budgetKind: event.target.value === 'lifetime' ? 'lifetime' : 'daily' })}><option value="daily">Daily budget</option><option value="lifetime">Lifetime budget</option></select>
                  </label>
                  <label className="in"><span>{state.budgetKind === 'daily' ? 'Daily budget (₹)' : 'Lifetime budget (₹)'}</span><input inputMode="numeric" value={state.budget} onChange={event => set({ budget: event.target.value })} /></label>
                  <label className="in"><span>Start</span><input type="datetime-local" value={state.startTime} onChange={event => set({ startTime: event.target.value })} /></label>
                  <label className="in"><span>End{state.budgetKind === 'lifetime' ? '' : ' (optional)'}</span><input type="datetime-local" value={state.endTime} onChange={event => set({ endTime: event.target.value })} /></label>
                </div>
                <label className="in"><span>Lead form</span>
                  <select value={state.formId} onChange={event => set({ formId: event.target.value })}>
                    <option value="">— Select a form —</option>
                    {forms.filter(form => form.status === 'ACTIVE').map(form => <option key={form.id} value={form.id}>{form.name}</option>)}
                  </select>
                </label>
                <div className="cset-grid">
                  <label className="in"><span>Latitude</span><input inputMode="decimal" value={state.lat} onChange={event => set({ lat: event.target.value })} /></label>
                  <label className="in"><span>Longitude</span><input inputMode="decimal" value={state.lng} onChange={event => set({ lng: event.target.value })} /></label>
                  <label className="in"><span>Radius (km)</span><input inputMode="numeric" value={state.radiusKm} onChange={event => set({ radiusKm: event.target.value })} /></label>
                </div>
                {estimateText(estimate) && <p className="muted" role="status">{estimateText(estimate)}</p>}
              </>
            )}
            {phase === 'ad' && (
              <>
                <label className="in"><span>Image (JPG or PNG, up to 5 MB)</span><input type="file" accept="image/jpeg,image/png" onChange={event => void pickImage(event)} /></label>
                {state.imageUrl && <img src={state.imageUrl} alt={`Preview of ${state.imageName}`} style={{ maxWidth: 240, maxHeight: 240, borderRadius: 6 }} />}
                <label className="in"><span>Primary text</span><textarea rows={3} maxLength={2000} value={state.primaryText} onChange={event => set({ primaryText: event.target.value })} /></label>
                <label className="in"><span>Headline</span><input maxLength={255} value={state.headline} onChange={event => set({ headline: event.target.value })} /></label>
                <label className="in"><span>Button</span>
                  <select value={state.cta} onChange={event => set({ cta: event.target.value })}>{defaults.allowedCtas.map(cta => <option key={cta} value={cta}>{cta}</option>)}</select>
                </label>
              </>
            )}
            {phase === 'review' && (
              <>
                <dl className="cset-grid">
                  <div><dt>Campaign</dt><dd>{state.campaignName}</dd></div>
                  <div><dt>{state.budgetKind === 'daily' ? 'Daily budget' : 'Lifetime budget'}</dt><dd>{summary.amount}{summary.maxSpend && <small className="muted" style={{ display: 'block' }}>{summary.maxSpend}</small>}</dd></div>
                  <div><dt>Start</dt><dd>{state.startTime}</dd></div>
                  <div><dt>End</dt><dd>{state.endTime || 'No end date'}</dd></div>
                  <div><dt>Lead form</dt><dd>{forms.find(form => form.id === state.formId)?.name ?? state.formId}</dd></div>
                  <div><dt>Location</dt><dd>{state.lat}, {state.lng} within {state.radiusKm} km</dd></div>
                  <div><dt>Headline</dt><dd>{state.headline}</dd></div>
                  <div><dt>Primary text</dt><dd>{state.primaryText}</dd></div>
                  <div><dt>Button</dt><dd>{state.cta}</dd></div>
                  <div><dt>Image</dt><dd>{state.imageName || state.imageHash}</dd></div>
                </dl>
                <p>Everything is created PAUSED. Nothing spends money until you publish it.</p>
              </>
            )}
            {phase === 'publish' && (
              <>
                <p><b>The campaign is created on Meta and paused.</b></p>
                {warnings.map(warning => <p key={warning} className="muted" role="status">{warning}</p>)}
                <p>{isAdmin ? 'Publish it to start running ads.' : 'Publishing needs admin approval. It stays paused until an admin approves.'}</p>
              </>
            )}
          </fieldset>
          {stepErrors.map(item => <em key={item} className="err" role="alert">{item}</em>)}
          {error && <em className="err" role="alert">{error}</em>}
    </Dialog>
      {pending && <MetaConfirm title="Publish campaign" what={`Publish "${state.campaignName || 'this campaign'}"`} before="Paused" after="Live" moneyText={pending.money} verdict={pending.verdict} busy={busy} confirmLabel="Publish now" onConfirm={() => void confirmPublish()} onCancel={() => setPending(null)} />}
      {discarding && <ConfirmDialog top title="Discard this campaign?" body={<p>Discard "{discarding.campaignName}"? What was created on Meta is deleted.</p>} confirmLabel="Discard campaign" destructive busy={busy} onConfirm={() => { const item = discarding; setDiscarding(null); void discard(item) }} onCancel={() => setDiscarding(null)} />}
    </>
  )
}
