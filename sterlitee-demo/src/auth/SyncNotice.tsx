import { fmtTime } from '../data/util'
import { STALE_SAVE } from '../release'
import { getLastSyncError } from './sharedStore'
import type { SyncStatus, ToastAction } from './useSharedDocuments'

export const OFFLINE_TEXT = 'Offline: changes are saved on this device only'

// Record changes are not kept on the device: a failed one is rolled back, and one still waiting is lost with the page.
export const RECORDS_OFFLINE_TEXT = "Can't reach the server. Changes to records aren't being saved."

export const offlineText = () => {
  const reason = getLastSyncError()
  return reason ? `${OFFLINE_TEXT} (${reason})` : OFFLINE_TEXT
}

export const formatTime = (timestamp: number) => fmtTime(new Date(timestamp).toISOString())

export const pillText = (status: SyncStatus) => {
  const records = status.recordsUnsaved ? RECORDS_OFFLINE_TEXT : ''
  if (!status.refused) return records || offlineText()
  return records ? `${STALE_SAVE} ${records}` : STALE_SAVE
}

// Failures are announced at once (alert); everything else politely (status).
export const isErrorToast = (message: string) => /^(could not|couldn't|cannot|can't|failed|error|unable|no access|not saved)/i.test(message.trim()) || /\b(failed|must|locked|someone else)\b/i.test(message)

// An explicit kind from the caller wins; without one the wording decides.
export function SyncNotice({ status, toast, action, kind }: { status: SyncStatus; toast: string; action?: ToastAction | null; kind?: 'error' | 'success' | null }) {
  return (
    <>
      {status.offline && <div className="sync-pill" role="status">{pillText(status)}</div>}
      {toast && <div className="sync-toast" role={(kind ? kind === 'error' : isErrorToast(toast)) ? 'alert' : 'status'}><span>{toast}</span>{action && <button type="button" className="toast-act" onClick={() => { action.run() }}>{action.label}</button>}</div>}
    </>
  )
}
