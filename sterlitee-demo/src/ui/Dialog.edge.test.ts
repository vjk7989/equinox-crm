import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { backdropAction, trapTarget } from './dialogLogic'

// No DOM in this repo (jsdom is not installed), so Dialog wiring is checked by reading the source.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const dialog = read('./Dialog.tsx')
const css = read('../styles/dialog.css')
const allCss = [read('../styles.css'), read('../styles/mobile-shell.css'), read('../styles/mobile-record.css'), read('../styles/mobile-admin.css'), css].join('\n')
const schedule = read('../crm/ScheduleModal.tsx')
const status = read('../crm/StatusChangeModal.tsx')

const between = (source: string, start: string, end: string) => {
  const from = source.indexOf(start)
  if (from < 0) return ''
  const to = source.indexOf(end, from + start.length)
  return source.slice(from, to < 0 ? undefined : to)
}
const dialogFn = between(dialog, 'export function Dialog(', 'export type ConfirmDialogProps')
const confirmFn = dialog.slice(dialog.indexOf('export function ConfirmDialog('))
const focusable = (dialog.match(/const FOCUSABLE = '([^']+)'/) ?? [])[1] ?? ''
const mountEffect = between(dialogFn, 'useEffect(', '}, [])')

describe('trapTarget edges', () => {
  it('zero focusable: never moves focus, for any active index or direction', () => {
    for (const active of [-1, 0, 1]) for (const shift of [false, true]) expect(trapTarget(0, active, shift)).toBeNull()
  })
  it('negative count is treated like zero', () => expect(trapTarget(-3, 0, false)).toBeNull())
  it('one focusable: Tab and Shift+Tab both stay on it', () => {
    expect(trapTarget(1, 0, false)).toBe(0)
    expect(trapTarget(1, 0, true)).toBe(0)
  })
  it('one focusable, focus outside: pulled onto it both ways', () => {
    expect(trapTarget(1, -1, false)).toBe(0)
    expect(trapTarget(1, -1, true)).toBe(0)
  })
  it('Shift+Tab from first wraps to last; Tab from last wraps to first', () => {
    expect(trapTarget(5, 0, true)).toBe(4)
    expect(trapTarget(5, 4, false)).toBe(0)
  })
  it('boundary neighbours are left to the browser', () => {
    expect(trapTarget(5, 1, true)).toBeNull() // just past first
    expect(trapTarget(5, 3, false)).toBeNull() // just before last
    expect(trapTarget(5, 4, true)).toBeNull() // Shift+Tab from last
    expect(trapTarget(5, 0, false)).toBeNull() // Tab from first
  })
  it('stale index past the end (item removed while focused) wraps to first on Tab', () => expect(trapTarget(2, 7, false)).toBe(0))
  it('two items: Tab from first is native, from last wraps', () => {
    expect(trapTarget(2, 0, false)).toBeNull()
    expect(trapTarget(2, 1, false)).toBe(0)
    expect(trapTarget(2, 1, true)).toBeNull()
    expect(trapTarget(2, 0, true)).toBe(1)
  })
})

describe('FOCUSABLE selector feeding trapTarget (skips disabled, hidden, tabindex=-1)', () => {
  const branches = focusable.split(',').map(part => part.trim())
  it('is present and covers the common controls', () => {
    for (const tag of ['a[href]', 'button', 'input', 'select', 'textarea', '[tabindex]']) expect(branches.some(branch => branch.startsWith(tag))).toBe(true)
  })
  it('skips disabled form controls', () => {
    for (const tag of ['button', 'input', 'select', 'textarea']) expect(branches.find(branch => branch.startsWith(tag))).toContain(':not([disabled])')
  })
  it('skips hidden inputs', () => expect(branches.find(branch => branch.startsWith('input'))).toContain(':not([type=hidden])'))
  it('the bare [tabindex] branch skips tabindex=-1', () => expect(branches.find(branch => branch.startsWith('[tabindex]'))).toContain(':not([tabindex="-1"])'))
  // BUG Dialog.tsx:5 — only the bare [tabindex] branch excludes -1; <button tabindex="-1"> and <a href tabindex="-1"> still match,
  // so Tab can wrap onto an element the page deliberately took out of the tab order.
  it('every branch skips tabindex=-1 (e.g. <button tabindex="-1">)', () => {
    for (const branch of branches) expect(branch).toContain(':not([tabindex="-1"])')
  })
  // BUG Dialog.tsx:43 — querySelectorAll returns elements inside [hidden] / display:none containers; nothing filters them,
  // so trapTarget can pick an invisible control and focus silently vanishes.
  it('Tab items are filtered to visible elements', () => {
    expect(dialog).toMatch(/getClientRects|checkVisibility|offsetParent|closest\(['"]\[hidden\]/)
  })
})

describe('backdropAction: dirty x busy', () => {
  it('clean, not busy -> close', () => expect(backdropAction(false)).toBe('close'))
  it('dirty, not busy -> ask', () => expect(backdropAction(true)).toBe('ask'))
  it('busy is gated before backdropAction is reached (clean or dirty -> nothing)', () => {
    const onBackdrop = between(dialogFn, 'const onBackdrop', 'return (')
    expect(onBackdrop).toMatch(/if \(event\.target !== event\.currentTarget \|\| busy\) return/)
    expect(onBackdrop.indexOf('busy')).toBeLessThan(onBackdrop.indexOf('dismiss()'))
  })
  it('only a press on the backdrop itself counts (drag out of the box does not close)', () => {
    expect(dialogFn).toMatch(/onMouseDown=\{onBackdrop\}/)
    expect(dialogFn).toContain('event.target !== event.currentTarget')
  })
  it('the decision is the only route: dismiss() delegates to backdropAction', () => expect(dialogFn).toMatch(/const dismiss = \(\) => \{ if \(backdropAction\(isDirty\) === 'ask'\) setAsking\(true\); else onClose\(\) \}/))
  it('dirty defaults to "user typed or picked something" and an explicit prop wins', () => {
    expect(dialogFn).toContain('const isDirty = dirty ?? touched')
    expect(dialogFn).toMatch(/onInput=\{\(\) => setTouched\(true\)\}/)
    expect(dialogFn).toMatch(/onChange=\{\(\) => setTouched\(true\)\}/)
  })
})

describe('ARIA', () => {
  it('role=dialog, aria-modal=true, aria-labelledby points at the title span', () => {
    expect(dialogFn).toContain('role="dialog"')
    expect(dialogFn).toContain('aria-modal="true"')
    expect(dialogFn).toContain('aria-labelledby={titleId}')
    expect(dialogFn).toMatch(/<span id=\{titleId\}>\{title\}<\/span>/)
  })
  it('title id is stable per instance (useRef) so two open dialogs do not share one', () => {
    expect(dialogFn).toMatch(/const titleId = useRef\(`dlg-\$\{Math\.random\(\)/)
  })
})

describe('focus', () => {
  it('opens on the first field in the body, falling back to any focusable, then the box', () => {
    expect(mountEffect).toMatch(/visibleFocusables\(node\.querySelector\('\.mo-b'\)\)\[0\] \?\? visibleFocusables\(node\.querySelector\('\.mo-f'\)\)\[0\] \?\? visibleFocusables\(node\)\[0\] \?\? node/)
  })
  it('does not steal focus from an autoFocus field already inside', () => expect(mountEffect).toContain('!node.contains(document.activeElement)'))
  it('box is focusable as last resort but not in the tab order', () => expect(dialogFn).toContain('tabIndex={-1}'))
  it('returns focus to the opener on close, only if it is still in the page', () => expect(mountEffect).toMatch(/return \(\) => \{ if \(opener && document\.contains\(opener\)\) opener\.focus\(\) \}/))
  it('Tab wraps via trapTarget and preventDefault only when it wraps', () => {
    const onKeyDown = between(dialogFn, 'const onKeyDown', 'const onBackdrop')
    expect(onKeyDown).toContain('trapTarget(items.length, items.indexOf(document.activeElement as HTMLElement), event.shiftKey)')
    expect(onKeyDown).toMatch(/if \(target !== null\) \{ event\.preventDefault\(\); items\[target\]\?\.focus\(\) \}/)
  })
  // BUG Dialog.tsx:33 — the opener is read inside useEffect, which runs after React applies a child's autoFocus.
  // StatusChangeModal's textarea has autoFocus, so "opener" is that textarea; on close it is unmounted and focus is lost
  // instead of returning to the button that opened the modal. Fix: capture during render, e.g.
  // `const opener = useRef(document.activeElement as HTMLElement | null).current` (or in a useState initializer).
  it('captures the opener before children autoFocus (StatusChangeModal uses autoFocus)', () => {
    expect(status).toContain('autoFocus')
    expect(mountEffect).not.toMatch(/opener = document\.activeElement/)
  })
})

describe('Escape, Close, busy', () => {
  it('Close button: aria-label, type=button, disabled while busy', () => {
    expect(dialogFn).toMatch(/<button type="button" className="ico dlg-x" aria-label="Close" disabled=\{busy\} onClick=\{dismiss\}>/)
  })
  it('Escape ignored while busy and while the discard prompt is up', () => expect(dialogFn).toMatch(/if \(event\.key === 'Escape'\) \{ event\.stopPropagation\(\); if \(!busy && !asking\) dismiss\(\); return \}/))
  // Depends on the in-progress change: Escape and Close ask on a dirty form (both must go through dismiss(), not onClose()).
  it('[pending dev change] Escape on a dirty form asks instead of closing', () => {
    expect(between(dialogFn, "event.key === 'Escape'", 'return }')).toContain('dismiss()')
    expect(between(dialogFn, "event.key === 'Escape'", 'return }')).not.toContain('onClose()')
  })
  it('[pending dev change] Close button on a dirty form asks instead of closing', () => {
    expect(dialogFn).toMatch(/className="ico dlg-x"[^>]*onClick=\{dismiss\}/)
    expect(dialogFn).not.toMatch(/className="ico dlg-x"[^>]*onClick=\{onClose\}/)
  })
})

describe('Discard prompt and nesting', () => {
  const prompt = (dialogFn.match(/\{asking && <ConfirmDialog[^\n]+/) ?? [''])[0]
  it('asks "Discard changes?" with "Keep editing" and "Discard", destructive', () => {
    expect(prompt).toContain('title="Discard changes?"')
    expect(prompt).toContain('confirmLabel="Discard"')
    expect(prompt).toContain('cancelLabel="Keep editing"')
    expect(prompt).toContain(' destructive ')
  })
  it('prompt stacks above with top', () => expect(prompt).toMatch(/<ConfirmDialog top /))
  it('Discard closes the parent; Keep editing only hides the prompt', () => {
    expect(prompt).toContain('onConfirm={() => { setAsking(false); onClose() }}')
    expect(prompt).toContain('onCancel={() => setAsking(false)}')
  })
  it('Escape closes only the top dialog: prompt is a sibling (no React bubbling into parent), stops propagation, parent ignores while asking', () => {
    expect(dialogFn).toMatch(/<\/div>\n\s*<\/div>\n\s*\{asking && <ConfirmDialog/)
    expect(dialogFn).toContain('event.stopPropagation()')
    expect(dialogFn).toContain('!asking')
  })
  it('prompt itself is never dirty, so Escape on it cancels straight away', () => expect(confirmFn).toContain('dirty={false}'))
  it('top dialog sits above the base overlay', () => {
    const layer = (value: string) => Number(value.startsWith('var(') ? (read('../styles/tokens.css').match(new RegExp(`${value.slice(4, -1)}:(\\d+)`)) ?? [])[1] : value)
    const base = layer((allCss.match(/\.ov\{[^}]*z-index:([^;}]+)/) ?? [])[1])
    const top = layer((css.match(/\.ov\.top\{z-index:([^}]+)\}/) ?? [])[1])
    expect(top).toBeGreaterThan(base)
  })
})

describe('ConfirmDialog', () => {
  it('destructive adds the danger class and CSS styles it', () => {
    expect(confirmFn).toMatch(/className=\{`btn pri\$\{destructive \? ' danger' : ''\}`\}/)
    expect(css).toMatch(/\.btn\.pri\.danger\{[^}]*background/)
  })
  it('confirm label is a required string prop (no "OK" default); cancel defaults to Cancel', () => {
    expect(dialog).toMatch(/confirmLabel: string\n/)
    expect(confirmFn).toContain("cancelLabel = 'Cancel'")
    expect(confirmFn).not.toMatch(/confirmLabel = /)
  })
  it('busy disables both buttons and the dialog close paths', () => {
    expect(confirmFn).toMatch(/className="btn" disabled=\{busy\}/)
    expect(confirmFn).toMatch(/disabled=\{busy\} onClick=\{onConfirm\}/)
    expect(confirmFn).toContain('busy={busy}')
  })
  it('both buttons are type=button so they never submit an enclosing form', () => expect((confirmFn.match(/<button type="button"/g) ?? []).length).toBe(2))
})

describe('CSS', () => {
  it('close button is at least 44x44', () => {
    expect(css).toMatch(/\.mo-h \.dlg-x\{[^}]*min-width:44px/)
    expect(css).toMatch(/\.mo-h \.dlg-x\{[^}]*min-height:44px/)
  })
  it('close button is a flex box so the icon centers inside 44px', () => expect(allCss).toMatch(/\.ico\{[^}]*display:flex/))
  it('nothing caps the close button below 44px', () => expect(allCss).not.toMatch(/\.(ico|dlg-x)[^{]*\{[^}]*(max-width|max-height):\s*([0-3]?\d|4[0-3])px/))
  it('only the box container drops its outline (controls keep theirs)', () => {
    expect(css).toContain('.modal:focus{outline:none}')
    expect(css).not.toMatch(/\.modal (button|\*|\.btn)[^{]*:focus[^{]*\{[^}]*outline:\s*(none|0)/)
  })
  // BUG src/styles/dialog.css (whole file; also styles.css) — no :focus-visible rule exists anywhere, so keyboard users get no
  // designed focus ring on the Close button or footer buttons (inputs only have :focus at styles.css:48/100). Fix, e.g.:
  // `.modal button:focus-visible,.modal .btn:focus-visible{outline:2px solid var(--ring);outline-offset:2px}`
  it('dialog buttons have a :focus-visible style', () => expect(allCss).toMatch(/(\.dlg-x|\.modal[^{]*button|\.btn)[^{]*:focus-visible/))
})

describe('ScheduleModal and StatusChangeModal on Dialog', () => {
  for (const [name, source, close] of [['ScheduleModal', schedule, 'onClose'], ['StatusChangeModal', status, 'onCancel']] as const) {
    it(`${name}: uses shared Dialog with busy and onClose wired`, () => {
      expect(source).toContain("import { Dialog } from '../ui/Dialog'")
      expect(source).toMatch(new RegExp(`<Dialog title=\\{[^}]+\\}?[^>]*onClose=\\{${close}\\} busy=\\{busy\\}`))
      expect(source).not.toMatch(/className="ov"/)
    })
    it(`${name}: save goes through useSubmit, buttons disable while saving and offer Retry after a failure`, () => {
      expect(source).toMatch(/submit\(\(\) => onSave\(/)
      // DS-A6: Button busy disables the button and shows "Saving…"; Cancel stays disabled while busy.
      expect(source).toMatch(/<Button variant="primary" busy=\{busy\}(?: disabled=\{missingTitle\})? onClick=\{save\}>\{saveError \? 'Retry'/)
      expect(source).toMatch(/<Button disabled=\{busy\} onClick=\{requestClose\}>Cancel<\/Button>/)
      expect(source).toContain('{(error || saveError) && <Banner tone="bad">')
    })
    it(`${name}: does not pass dirty, so Dialog tracks typing itself`, () => expect(source).not.toMatch(/<Dialog[^>]*dirty=/))
  }
  it('ScheduleModal: validation error blocks save before submit', () => expect(schedule).toMatch(/if \('error' in built\) return setError\(built\.error\)\n\s*void submit/))
  it('StatusChangeModal: required note and loss reason block save before submit', () => {
    expect(status).toMatch(/if \(required && clean\.length < MIN_NOTE\) return setError/)
    expect(status).toMatch(/if \(asksLoss && !reason\) return setError/)
  })
})
