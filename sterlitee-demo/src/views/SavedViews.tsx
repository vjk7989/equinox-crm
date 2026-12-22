import { useEffect, useState } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { ConfirmDialog, Dialog } from '../ui/Dialog'
import { takePendingView, type ViewFilters } from './userViews'
import { useUserViews } from './useUserViews'

type SavedViewsProps = { page: string; current: ViewFilters; onApply: (filters: ViewFilters) => void }

export function SavedViews({ page, current, onApply }: SavedViewsProps) {
  const { stored, keep, error } = useUserViews()
  const [chosen, setChosen] = useState('')
  const [name, setName] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  useEffect(() => {
    const view = takePendingView(page)
    if (view) {
      setChosen(view.id)
      onApply(view.filters)
    }
  }, [page])
  const views = (stored?.views ?? []).filter(view => view.page === page)
  const picked = views.find(view => view.id === chosen)
  const add = () => {
    const view = { id: crypto.randomUUID(), name: name!.trim(), page, filters: current }
    setChosen(view.id)
    setName(null)
    // A failed save gives the name back for another try.
    void keep(found => ({ ...found, views: [...found.views, view] })).then(saved => { if (!saved) setName(typed => typed ?? view.name) })
  }
  return (<>
    <div className="hr-actions">
      {views.length > 0 && <select className="mini" aria-label="Saved views" value={picked ? chosen : ''} onChange={event => { setChosen(event.target.value); const view = views.find(item => item.id === event.target.value); if (view) onApply(view.filters) }}>
        <option value="">Saved views</option>
        {views.map(view => <option key={view.id} value={view.id}>{view.name}</option>)}
      </select>}
      <Button size="sm" disabled={!stored} onClick={() => setName('')}>Save view</Button>
      {picked && <Button size="sm" onClick={() => setRemoving(true)}>Delete view</Button>}
    </div>
    {error && <Banner tone="bad">{error}</Banner>}
    {name !== null && <Dialog title="Save this view" onClose={() => setName(null)} dirty={name !== ''}
      footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" disabled={!name.trim()} onClick={add}>Save</Button></>}>
      <p className="muted">Keeps the search and filters chosen now.</p>
      <label className="in"><span>Name</span><input value={name} maxLength={60} onChange={event => setName(event.target.value)} /></label>
    </Dialog>}
    {removing && picked && <ConfirmDialog title={`Delete "${picked.name}"?`} body="Only the saved view goes. No records change." confirmLabel="Delete view" destructive onCancel={() => setRemoving(false)}
      onConfirm={() => { const gone = picked.id; void keep(found => ({ views: found.views.filter(view => view.id !== gone), tiles: found.tiles.filter(id => id !== 'view:' + gone) })); setRemoving(false) }} />}
  </>)
}
