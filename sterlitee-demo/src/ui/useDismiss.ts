import { useCallback, useEffect, useRef, type RefObject } from 'react'

// Anything the drawer may have opened, or sit on top of it: a click there is not "outside".
export const NESTED_SELECTOR = '.ov, [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], .toast'

export type DismissOptions = {
  // Clicks on these (the row that opened the panel) are left to their own handler.
  ignore?: string
  // Give focus back to what was focused when the panel opened. Off for a popup that keeps focus on its own button.
  restoreFocus?: boolean
  // A popup that stays mounted passes whether it is open.
  active?: boolean
}

const asElement = (value: unknown): Element | null => (value && typeof (value as Element).closest === 'function' ? (value as Element) : null)

export function shouldDismissOnPointer(target: Element | null, panel: Element | null, ignore?: string): boolean {
  if (!target || !panel || panel.contains(target)) return false
  if (target.closest(NESTED_SELECTOR)) return false
  if (ignore && target.closest(ignore)) return false
  return true
}

export function shouldDismissOnKey(event: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'target'>, panel: Element | null): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false
  const target = asElement(event.target)
  // A dialog or menu that is open handles its own Esc.
  if (target && !panel?.contains(target) && target.closest(NESTED_SELECTOR)) return false
  return true
}

// Esc and a click outside close a drawer or popup. Esc and the returned `dismiss` hand focus back to the opener; an outside click leaves focus where the user clicked.
export function useDismiss(panel: RefObject<HTMLElement | null>, onClose: () => void, { ignore, restoreFocus = true, active = true }: DismissOptions = {}): () => void {
  // Read during render, before a child's autofocus moves focus off the opener.
  const opener = useRef<HTMLElement | null>(null)
  const wasActive = useRef(false)
  if (active && !wasActive.current && typeof document !== 'undefined') opener.current = document.activeElement as HTMLElement | null
  wasActive.current = active
  const latest = useRef(onClose)
  latest.current = onClose
  const close = useCallback((returnFocus: boolean) => {
    latest.current()
    const target = opener.current
    if (returnFocus && restoreFocus && target) setTimeout(() => { if (document.contains(target)) target.focus() }, 0)
  }, [restoreFocus])
  const dismiss = useCallback(() => close(true), [close])
  useEffect(() => {
    if (!active) return
    const onKey = (event: KeyboardEvent) => { if (shouldDismissOnKey(event, panel.current)) close(true) }
    const onPointer = (event: MouseEvent) => { if (shouldDismissOnPointer(asElement(event.target), panel.current, ignore)) close(false) }
    document.addEventListener('keydown', onKey)
    document.addEventListener('mousedown', onPointer)
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onPointer) }
  }, [panel, close, ignore, active])
  return dismiss
}
