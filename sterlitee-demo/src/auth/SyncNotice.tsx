import type { SyncStatus } from './useSharedAccess'

export const OFFLINE_TEXT = 'Offline: changes are saved on this device only'

export const formatTime = (timestamp: number) => new Date(timestamp).toLocaleTimeString('en-GB')

export function SyncNotice({ status, toast }: { status: SyncStatus; toast: string }) {
  return (
    <>
      {status.shared && status.offline && <div className="sync-pill" role="status">{OFFLINE_TEXT}</div>}
      {toast && <div className="sync-toast" role="alert">{toast}</div>}
    </>
  )
}
