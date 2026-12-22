import { doc, getDoc, setDoc } from 'firebase/firestore'
import { auth, db } from '../firebase'

export type ViewFilters = { q: string; status: string; view: string; custom: Record<string, string> }
export type SavedView = { id: string; name: string; page: string; filters: ViewFilters }
export type UserViews = { views: SavedView[]; tiles: string[] }

const text = (value: unknown) => (typeof value === 'string' ? value : '')
const record = (value: unknown) => (typeof value === 'object' && value !== null ? value : {}) as Record<string, unknown>

export function parseUserViews(raw: unknown): UserViews {
  const stored = record(raw)
  const views = (Array.isArray(stored.views) ? stored.views : []).map(record).filter(view => text(view.id) && text(view.name) && text(view.page)).map(view => {
    const filters = record(view.filters)
    const custom = Object.fromEntries(Object.entries(record(filters.custom)).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    return { id: text(view.id), name: text(view.name), page: text(view.page), filters: { q: text(filters.q), status: text(filters.status), view: text(filters.view), custom } }
  })
  return { views, tiles: (Array.isArray(stored.tiles) ? stored.tiles : []).filter((id): id is string => typeof id === 'string') }
}

const mine = () => doc(db, 'user_views', auth.currentUser!.uid)
export const loadUserViews = async () => parseUserViews((await getDoc(mine())).data())
// Each change is made on what the server holds now, so views saved on another device stay. One at a time.
// ponytail: not a transaction; two devices saving in the same instant could still overwrite each other.
let queue: Promise<unknown> = Promise.resolve()
export const changeUserViews = (change: (current: UserViews) => UserViews): Promise<UserViews> => {
  const run = queue.then(async () => {
    const next = change(await loadUserViews())
    await setDoc(mine(), next)
    return next
  })
  queue = run.catch(() => {})
  return run
}

// A dashboard tile opens a list page, which takes the view up once it is on screen.
let pending: SavedView | null = null
export const openSavedView = (view: SavedView) => {
  pending = view
  location.hash = '#/' + view.page
}
export const takePendingView = (page: string) => {
  const view = pending?.page === page ? pending : null
  if (view) pending = null
  return view
}
