import { useEffect, useRef } from 'react'

// For a page whose buttons go away or are disabled once used (Retry, Save, opening a record): the focus
// they held would drop to the document, so the page takes it. The element needs tabIndex={-1}.
export function useKeptFocus<TElement extends HTMLElement>() {
  const page = useRef<TElement>(null)
  useEffect(() => {
    const node = page.current
    if (!node) return
    let held: Element | null = null
    const hold = (event: Event) => { held = event.target as Element }
    const watch = new MutationObserver(() => {
      // An open dialog looks after its own focus.
      if (held && !node.querySelector('[role="dialog"]') && (!held.isConnected || held.matches(':disabled')) && (document.activeElement === document.body || document.activeElement === held)) node.focus({ preventScroll: true })
    })
    node.addEventListener('focusin', hold)
    watch.observe(node, { subtree: true, childList: true, attributeFilter: ['disabled'] })
    return () => { node.removeEventListener('focusin', hold); watch.disconnect() }
  }, [])
  return page
}
