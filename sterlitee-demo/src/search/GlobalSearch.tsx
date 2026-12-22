import { useRef, useState, type FormEvent } from 'react'
import { httpsCallable } from 'firebase/functions'
import { Search } from 'lucide-react'
import { labelOf } from '../../functions/src/crm/listsLib'
import { useCrmSettings } from '../crm/crmSettings'
import { functions } from '../firebase'
import { Banner } from '../ui/Banner'
import { Dialog } from '../ui/Dialog'
import { hitHref, KIND_LABELS, type Hit } from './searchHits'

type Answer = { results: Hit[]; capped: boolean; phoneSearchOff: boolean }

export function GlobalSearch() {
  const { lists } = useCrmSettings()
  // The server sends list ids; show the admin's names.
  const subtitle = (hit: Hit) => {
    const items = { deal: lists.dealStages, task: lists.taskStatuses, unit: lists.unitStatuses }[hit.kind]
    return items && hit.subtitle ? labelOf(items, hit.subtitle) : hit.subtitle
  }
  const [q, setQ] = useState('')
  const [asked, setAsked] = useState<{ q: string; answer?: Answer; error?: string } | null>(null)
  const latest = useRef(0)
  const search = (event: FormEvent) => {
    event.preventDefault()
    const text = q.trim()
    if (text.length < 2) return
    const turn = ++latest.current
    setAsked({ q: text })
    httpsCallable<{ q: string }, Answer>(functions, 'globalSearch')({ q: text }).then(
      result => { if (turn === latest.current) setAsked({ q: text, answer: result.data }) },
      () => { if (turn === latest.current) setAsked({ q: text, error: 'Search failed. Try again.' }) })
  }
  const close = () => { latest.current += 1; setAsked(null) }
  const answer = asked?.answer
  return (<>
    <form className="search" role="search" onSubmit={search}><Search size={14} /><input type="search" enterKeyHint="search" aria-label="Search everything" placeholder="Search everything" value={q} onChange={event => setQ(event.target.value)} /></form>
    {asked && <Dialog title={`Search: ${asked.q}`} onClose={close}>
      {asked.error && <Banner tone="bad">{asked.error}</Banner>}
      {!answer && !asked.error && <p className="muted">Searching…</p>}
      {answer?.phoneSearchOff && <Banner tone="info">Your role cannot search by phone number. Search by name.</Banner>}
      {answer && !answer.phoneSearchOff && !answer.results.length && <p className="muted">Nothing found. Try the start of the name.</p>}
      {answer?.capped && <Banner tone="warn">Not everything is shown. Type more to narrow it.</Banner>}
      {answer?.results.map(hit => <a className="gs-hit" key={hit.kind + hit.id} href={hitHref(hit)} onClick={close}>
        <b>{hit.title || 'No name'}</b><small className="muted">{[KIND_LABELS[hit.kind] ?? hit.kind, subtitle(hit), hit.phone].filter(Boolean).join(' · ')}</small>
      </a>)}
    </Dialog>}
  </>)
}
