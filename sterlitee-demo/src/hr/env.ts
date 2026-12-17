import type { Directory } from '../auth/directory'
import type { Role } from '../auth/roles'
import type { HrSettings } from './settings'

type Row = Record<string, any>

// Everything an HR page needs from the app shell; pages never reach for App state themselves.
export type HrEnv = {
  user: { email: string; name: string }
  role: Role
  // Server rules are the real gate; this only decides which controls to draw.
  isHr: boolean
  settings: HrSettings
  updateSettings: (change: (settings: HrSettings) => HrSettings) => void
  directory: Directory
  notify: (message: string) => void
  store: Record<string, Row[]>
}
