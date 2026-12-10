import { getLastSyncError } from './sharedStore'
import type { SyncStatus } from './useSharedDocuments'

export const OFFLINE_TEXT = 'Offline: changes are saved on this device only'

export const offlineText = () => {
  const reason = getLastSyncError()
  return reason ? `${OFFLINE_TEXT} (${reason})` : OFFLINE_TEXT
}

export const formatTime = (timestamp: number) => new Date(timestamp).toLocaleTimeString('en-GB')

export function SyncNotice({ status, toast }: { status: SyncStatus; toast: string }) {
  return (
    <>
      {status.shared && status.offline && <div className="sync-pill" role="status">{offlineText()}</div>}
      {toast && <div className="sync-toast" role="alert">{toast}</div>}
    </>
  )
}
