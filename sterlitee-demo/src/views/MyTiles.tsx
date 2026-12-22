import { useState } from 'react'
import { sanitizeCommand } from '../../functions/src/command/commandLib'
import { DrillView } from '../command/DrillView'
import { useCrm } from '../crm/context'
import { useCrmSettings } from '../crm/crmSettings'
import { isArchived } from '../crm/leadViews'
import { resolveStatus } from '../crm/leadStatuses'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Dialog } from '../ui/Dialog'
import { Panel } from '../ui/Panel'
import { StatTile } from '../ui/StatTile'
import { FIGURE_TILES, type TileStore } from './tileFigures'
import { openSavedView } from './userViews'
import { useUserViews } from './useUserViews'

export function MyTiles({ store }: { store: TileStore }) {
  const settings = useCrmSettings()
  const { statuses } = useCrm()
  const { stored, keep, error } = useUserViews()
  const [choosing, setChoosing] = useState<string[] | null>(null)
  const [open, setOpen] = useState('')
  const command = sanitizeCommand((settings as { command?: unknown }).command)
  const context = { lists: settings.lists, taskOverdueDays: command.taskOverdueDays, staleLeadDays: command.staleLeadDays, isLive: (lead: Record<string, any>) => !isArchived(lead) && resolveStatus(lead.status, statuses).status?.isFinal !== true, now: Date.now() }
  const views = stored?.views ?? []
  const choices = [...FIGURE_TILES.map(tile => ({ id: tile.id, label: tile.label })), ...views.map(view => ({ id: 'view:' + view.id, label: `Saved view: ${view.name}` }))]
  const tiles = stored?.tiles ?? []
  const figure = FIGURE_TILES.find(tile => tile.id === open)
  return (<Panel title="My tiles">
    {error && <Banner tone="bad">{error}</Banner>}
    {figure ? <DrillView key={figure.id} title={figure.label} items={figure.items(store, context)} loading={false} failed={false} onClose={() => setOpen('')} /> : <>
      <div className="stat-grid">
        {tiles.map(id => {
          const tile = FIGURE_TILES.find(item => item.id === id)
          if (tile) return <StatTile key={id} label={tile.label} value={tile.items(store, context).length} onClick={() => setOpen(id)} />
          const view = views.find(item => 'view:' + item.id === id)
          return view ? <StatTile key={id} label={view.name} value="Open" note="Saved view" onClick={() => openSavedView(view)} /> : null
        })}
      </div>
      <Button size="sm" disabled={!stored} onClick={() => setChoosing(tiles)}>Choose tiles</Button>
    </>}
    {choosing && <Dialog title="My tiles" onClose={() => setChoosing(null)}
      footer={requestClose => <><Button onClick={requestClose}>Cancel</Button><Button variant="primary" onClick={() => { const tiles = choosing; void keep(found => ({ ...found, tiles })); setChoosing(null) }}>Save</Button></>}>
      {choices.map(choice => <label className="hr-check" key={choice.id}><input type="checkbox" checked={choosing.includes(choice.id)} onChange={event => setChoosing(event.target.checked ? [...choosing, choice.id] : choosing.filter(id => id !== choice.id))} />{choice.label}</label>)}
    </Dialog>}
  </Panel>)
}
