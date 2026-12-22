import { cloneElement, useState, type ReactElement } from 'react'

// Holds its button while the export runs, so a double click makes one file and one log entry.
export function OneAtATime({ children }: { children: ReactElement<{ onClick?: () => unknown; disabled?: boolean }> }) {
  const [busy, setBusy] = useState(false)
  return cloneElement(children, {
    disabled: busy || children.props.disabled,
    onClick: () => { setBusy(true); void Promise.resolve(children.props.onClick?.()).finally(() => setBusy(false)) },
  })
}
