import { useEffect, useState } from 'react'
import { addDoc, collection, onSnapshot, serverTimestamp } from 'firebase/firestore'
import { db } from '../firebase'
import { fmtDT, inr } from '../data/util'
import { useCrm } from './context'
import { checkRound, roundFromDoc, sortRounds, MAX_NOTE, type NegotiationRound } from './negotiation'
import { useSubmit } from './useSubmit'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'

// Append-only ledger of price talks on a deal: rounds can be added, never edited or removed.
export function NegotiationPanel({ dealId, canAdd }: { dealId: string; canAdd: boolean }) {
  const { user, staffNames } = useCrm()
  const [rounds, setRounds] = useState<NegotiationRound[]>([])
  const [loadError, setLoadError] = useState(false)
  const [form, setForm] = useState({ price: '', discount: '', approver: '', note: '' })
  const [errors, setErrors] = useState<Record<string, string>>({})
  const save = useSubmit()
  useEffect(() => onSnapshot(collection(db, 'crm_deals', dealId, 'negotiations'), snapshot => {
    setLoadError(false)
    setRounds(sortRounds(snapshot.docs.map(item => roundFromDoc(item.id, item.data({ serverTimestamps: 'estimate' })))))
  }, () => setLoadError(true)), [dealId])
  const set = (key: keyof typeof form) => (value: string) => setForm(current => ({ ...current, [key]: value }))
  const add = () => {
    const checked = checkRound(form)
    setErrors(checked.ok ? {} : checked.errors)
    if (!checked.ok) return
    void save.submit(async () => {
      await addDoc(collection(db, 'crm_deals', dealId, 'negotiations'), { ...checked.fields, by: user.email.trim().toLowerCase(), created: serverTimestamp() })
      setForm({ price: '', discount: '', approver: '', note: '' })
    })
  }
  return (
    <div className="panel" aria-label="Negotiation rounds">
      <h3>Negotiation rounds</h3>
      {loadError && <Banner tone="bad">Couldn't load rounds.</Banner>}
      {!rounds.length && !loadError && <p className="muted">No rounds yet.</p>}
      <ol className="neg-list">
        {rounds.map((round, index) => (
          <li key={round.id}>
            <strong>Round {index + 1}</strong> · {inr(round.price)}{round.discount > 0 && <> · discount asked {inr(round.discount)}</>} · approver {round.approver}
            {round.note && <div>{round.note}</div>}
            <div className="muted">{round.by} · {round.created ? fmtDT(round.created) : ''}</div>
          </li>
        ))}
      </ol>
      {canAdd && <div className="neg-form">
        <label className="in"><span>Price discussed (₹)</span><input inputMode="numeric" value={form.price} onChange={event => set('price')(event.target.value)} />{errors.price && <small className="ds-error" role="alert">{errors.price}</small>}</label>
        <label className="in"><span>Discount asked (₹)</span><input inputMode="numeric" value={form.discount} onChange={event => set('discount')(event.target.value)} />{errors.discount && <small className="ds-error" role="alert">{errors.discount}</small>}</label>
        <label className="in"><span>Approver</span><select value={form.approver} onChange={event => set('approver')(event.target.value)}><option value="">Choose…</option>{staffNames.map(name => <option key={name} value={name}>{name}</option>)}</select>{errors.approver && <small className="ds-error" role="alert">{errors.approver}</small>}</label>
        <label className="in"><span>Note</span><textarea rows={2} maxLength={MAX_NOTE} value={form.note} onChange={event => set('note')(event.target.value)} />{errors.note && <small className="ds-error" role="alert">{errors.note}</small>}</label>
        {save.error && <Banner tone="bad">{save.error}</Banner>}
        <Button variant="primary" busy={save.busy} onClick={add}>Add round</Button>
      </div>}
    </div>
  )
}
