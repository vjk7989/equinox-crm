import { useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { backdropAction, trapTarget } from './dialogLogic'

const FOCUSABLE = 'a[href]:not([tabindex="-1"]),button:not([disabled]):not([tabindex="-1"]),input:not([disabled]):not([type=hidden]):not([tabindex="-1"]),select:not([disabled]):not([tabindex="-1"]),textarea:not([disabled]):not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])'
const visibleFocusables = (root: ParentNode | null | undefined) => Array.from(root?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter(el => el.getClientRects().length > 0)

export type DialogProps = {
  title: string
  onClose: () => void
  children: ReactNode
  /** Buttons pinned at the bottom (inside .mo-f). Pass a function to get requestClose, so Cancel asks "Discard changes?" on a changed form. */
  footer?: ReactNode | ((requestClose: () => void) => ReactNode)
  /** Changed form? Default: true once the user types or picks something inside. A changed form asks "Discard changes?" on backdrop tap, Escape and Close. */
  dirty?: boolean
  /** Extra modal class: 'wide' | 'xl'. */
  size?: 'wide' | 'xl'
  /** Body class, default 'one' (single column). Pass '' for the two-column grid. */
  bodyClass?: string
  /** Disables the close button, Escape and backdrop (e.g. while saving). */
  busy?: boolean
  /** Stack above another dialog. */
  top?: boolean
}

export function Dialog({ title, onClose, children, footer, dirty, size, bodyClass = 'one', busy = false, top = false }: DialogProps) {
  const box = useRef<HTMLDivElement>(null)
  const [touched, setTouched] = useState(false)
  const [asking, setAsking] = useState(false)
  const titleId = useRef(`dlg-${Math.random().toString(36).slice(2, 9)}`).current
  const isDirty = dirty ?? touched

  // Read during the first render, before a child's autoFocus moves focus off the opener.
  const opener = useRef(typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null).current
  useEffect(() => {
    const node = box.current
    if (node && !node.contains(document.activeElement)) (visibleFocusables(node.querySelector('.mo-b'))[0] ?? visibleFocusables(node.querySelector('.mo-f'))[0] ?? visibleFocusables(node)[0] ?? node).focus()
    return () => { if (opener && document.contains(opener)) opener.focus() }
  }, [])

  // A focused button that is disabled or removed during a call drops focus to the page, where Tab and Escape no longer reach the dialog.
  useEffect(() => {
    const node = box.current
    if (!node) return
    const watch = new MutationObserver(() => {
      const active = document.activeElement
      // A dialog opened inside this one looks after its own focus.
      if (!node.querySelector('[role="dialog"]') && (!active || active === document.body || (node.contains(active) && active.matches(':disabled')))) node.focus()
    })
    watch.observe(node, { subtree: true, childList: true, attributeFilter: ['disabled'] })
    return () => watch.disconnect()
  }, [])

  const dismiss = () => { if (backdropAction(isDirty) === 'ask') setAsking(true); else onClose() }
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') { event.stopPropagation(); if (!busy && !asking) dismiss(); return }
    if (event.key !== 'Tab' || !box.current) return
    const items = visibleFocusables(box.current)
    // Everything is disabled mid-call: Tab must not walk out to the page behind.
    if (!items.length) { event.preventDefault(); return }
    const target = trapTarget(items.length, items.indexOf(document.activeElement as HTMLElement), event.shiftKey)
    if (target !== null) { event.preventDefault(); items[target]?.focus() }
  }
  const onBackdrop = (event: React.MouseEvent) => {
    if (event.target !== event.currentTarget || busy) return
    dismiss()
  }

  return (
    <>
      <div className={`ov${top ? ' top' : ''}`} onMouseDown={onBackdrop} onKeyDown={onKeyDown}>
        <div ref={box} className={`modal${size ? ` ${size}` : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onInput={() => setTouched(true)} onChange={() => setTouched(true)}>
          <div className="mo-h"><span id={titleId}>{title}</span><button type="button" className="ico dlg-x" aria-label="Close" disabled={busy} onClick={dismiss}><X size={16} /></button></div>
          <div className={`mo-b${bodyClass ? ` ${bodyClass}` : ''}`}>{children}</div>
          {footer && <div className="mo-f">{typeof footer === 'function' ? footer(dismiss) : footer}</div>}
        </div>
      </div>
      {asking && <ConfirmDialog top title="Discard changes?" body="What you entered will be lost." confirmLabel="Discard" cancelLabel="Keep editing" destructive onConfirm={() => { setAsking(false); onClose() }} onCancel={() => setAsking(false)} />}
    </>
  )
}

export type ConfirmDialogProps = {
  title: string
  body: ReactNode
  /** A verb, e.g. "Delete lead". Never "OK". */
  confirmLabel: string
  cancelLabel?: string
  destructive?: boolean
  busy?: boolean
  top?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export function ConfirmDialog({ title, body, confirmLabel, cancelLabel = 'Cancel', destructive = false, busy = false, top = false, onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <Dialog title={title} onClose={onCancel} dirty={false} busy={busy} top={top}
      footer={<><button type="button" className="btn" disabled={busy} onClick={onCancel}>{cancelLabel}</button><button type="button" className={`btn pri${destructive ? ' danger' : ''}`} disabled={busy} onClick={onConfirm}>{busy ? 'Working…' : confirmLabel}</button></>}>
      <div className="dlg-body">{body}</div>
    </Dialog>
  )
}
