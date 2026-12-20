// Design-system Phase 2 (DS-A4..A8, B4..B8, C3..C8) edge cases: behaviour the page migrations could have changed.
// No jsdom: renderToStaticMarkup, plain calls of hook-free components, and source checks.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { createElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { fmtDate, fmtDT, fmtStamp, fmtTime, inr, istDate } from './data/util'
import { money } from './hr/hrUi'
import { StatTile } from './ui/StatTile'
import { Segmented } from './ui/Segmented'
import { ConfirmDialog, Dialog } from './ui/Dialog'

const SRC = __dirname
const read = (file: string) => readFileSync(join(SRC, file), 'utf8')
const html = (node: ReactElement) => renderToStaticMarkup(node)

// Opening `<Dialog …>` / `<ConfirmDialog …>` tag text, tracking braces so `=>` inside props does not end it.
const openTag = (text: string, from: number) => {
  let depth = 0
  for (let end = from; end < text.length; end++) {
    const char = text[end]
    if (char === '{') depth++
    else if (char === '}') depth--
    else if (char === '>' && depth === 0 && text[end - 1] !== '=') return text.slice(from, end + 1)
  }
  return text.slice(from)
}
const dialogTag = (file: string, title: string) => {
  const text = read(file)
  const at = text.indexOf(`<Dialog title=${title}`)
  if (at < 0) throw new Error(`no <Dialog title=${title}> in ${file}`)
  return openTag(text, at)
}
const confirmTag = (file: string, title: string) => {
  const text = read(file)
  const at = text.indexOf(`<ConfirmDialog title="${title}"`)
  if (at < 0) throw new Error(`no <ConfirmDialog title="${title}"> in ${file}`)
  return openTag(text, at)
}

describe('B8 formatters: IST, empty and odd input (AC 4)', () => {
  it('fmtDate: one second before and at IST midnight (18:29:59Z / 18:30:00Z) fall on different days', () => {
    expect(fmtDate('2026-12-05T18:29:59Z')).toBe('05 Dec 2026')
    expect(fmtDate('2026-12-05T18:30:00Z')).toBe('06 Dec 2026')
  })
  it('istDate across midnight UTC, month end and year end', () => {
    expect(istDate('2026-12-31T18:29:59Z')).toBe('2026-12-31')
    expect(istDate('2026-12-31T18:30:00Z')).toBe('2027-01-01')
    expect(istDate('2026-02-28T23:59:59Z')).toBe('2026-03-01')
  })
  it('fmtTime / fmtStamp at IST midnight read 12:00 am and 00:00:00', () => {
    expect(fmtTime('2026-12-05T18:30:00Z')).toMatch(/^12:00 am$/i)
    expect(fmtStamp('2026-12-05T18:30:00Z')).toBe('06 Dec 2026 00:00:00')
    expect(fmtStamp('2026-12-31T18:30:00Z')).toBe('01 Jan 2027 00:00:00')
  })
  it('fmtDT: a date-only value or exact midnight UTC shows no fake 05:30 am time', () => {
    expect(fmtDT('2026-12-05')).toBe('05 Dec 2026')
    expect(fmtDT('2026-12-05T00:00:00Z')).toBe('05 Dec 2026')
    expect(fmtDT('2026-12-05T00:00:00.000Z')).toBe('05 Dec 2026')
    expect(fmtDT('2026-12-05T00:00:01Z')).toMatch(/^05 Dec 2026, 05:30 am$/i)
  })
  it('a number epoch is accepted at run time and read in IST', () => {
    expect(istDate(0 as unknown as string)).toBe('1970-01-01')
    expect(fmtStamp(0 as unknown as string)).toBe('01 Jan 1970 05:30:00')
  })
  it('fmtStamp and istDate turn invalid, empty, undefined and a Firestore {seconds} into a safe value', () => {
    for (const bad of ['', 'nope', undefined, { seconds: 1_765_000_000 }]) {
      expect(fmtStamp(bad as unknown as string)).toBe('—')
      expect(istDate(bad as unknown as string)).toBe('')
    }
  })
  // BUG data/util.ts:26-30 and :38 - fmtDate, fmtTime and fmtDT print "Invalid Date" for '', a bad string, undefined or a
  // Firestore {seconds}, while fmtStamp in the same set returns '—'. Fix: guard with Number.isNaN(d.getTime()) and return '—'.
  it('fmtDate / fmtTime / fmtDT never print "Invalid Date"', () => {
    for (const bad of ['', 'nope', undefined, { seconds: 1_765_000_000 }]) {
      const value = bad as unknown as string
      expect(fmtDate(value)).not.toMatch(/invalid/i)
      expect(fmtTime(value)).not.toMatch(/invalid/i)
      expect(fmtDT(value)).not.toMatch(/invalid/i)
    }
  })
  // BUG data/util.ts:38 - new Date(null) is the epoch, so a missing time shows as "01 Jan 1970, 05:30 am".
  // Fix: return '—' when iso is null/undefined/'' before parsing (same guard as above).
  it('fmtDT(null) does not show 1 Jan 1970', () => {
    expect(fmtDT(null as unknown as string)).not.toContain('1970')
  })
})

describe('B8 inr and HR money (AC 4)', () => {
  it('0, small, thousands, lakhs, crores', () => {
    expect(inr(0)).toBe('₹0')
    expect(inr(999)).toBe('₹999')
    expect(inr(1000)).toBe('₹1,000')
    expect(inr(100000)).toBe('₹1,00,000')
    expect(inr(42932480)).toBe('₹4,29,32,480')
  })
  it('decimals round to whole rupees; -0.4 is ₹0 not ₹-0', () => {
    expect(inr(1234.5)).toBe('₹1,235')
    expect(inr(1234.49)).toBe('₹1,234')
    expect(inr(-0.4)).toBe('₹0')
  })
  it('a huge but safe value keeps Indian grouping', () => expect(inr(123456789012)).toBe('₹1,23,45,67,89,012'))
  // BUG data/util.ts:1-8 - grp() groups the minus sign as a digit: inr(-500) is "₹-,500" (and -1500 is "₹-1,500"), unlike
  // rupees() in metaAlertsClient ("-₹1,500"). HR money now calls inr, so a negative HR amount regressed from "Rs. -500".
  // Fix: inr = n => (n < 0 ? '-₹' : '₹') + grp(Math.abs(n)).
  it('negative amounts read -₹500 and -₹1,500', () => {
    expect(inr(-500)).toBe('-₹500')
    expect(inr(-1500)).toBe('-₹1,500')
  })
  // BUG data/util.ts:8 - NaN and Infinity render as "₹NaN" / "₹Infin,ity". Fix: return '–' when !Number.isFinite(n).
  it('NaN and Infinity never reach the screen', () => {
    expect(inr(Number.NaN)).not.toMatch(/NaN/)
    expect(inr(Number.POSITIVE_INFINITY)).not.toMatch(/Infin/)
  })
  it('HR money shows ₹ and never "Rs."', () => {
    expect(money(25000)).toBe('₹25,000')
    expect(money(0)).toBe('₹0')
    expect(money(1234567.6)).toBe('₹12,34,568')
    expect(money(25000)).not.toContain('Rs')
  })
  it('no "Rs." left in HR source', () => {
    const hr = readdirSync(join(SRC, 'hr/pages')).filter(name => name.endsWith('.tsx')).map(name => `hr/pages/${name}`).concat(['hr/hrUi.tsx', 'hr/TeamCard.tsx', 'hr/NoticesCard.tsx'])
    const offenders = hr.filter(file => /['"`]Rs\.?\s/.test(read(file)))
    expect(offenders).toEqual([])
  })
})

describe('StatTile new props (AC 5)', () => {
  it('plain tile: a div, no aria-pressed, numeric 0 value is shown', () => {
    const out = html(createElement(StatTile, { label: 'Total', value: 0 }))
    expect(out).toMatch(/^<div class="stat-tile">/)
    expect(out).toContain('<strong class="stat-value">0</strong>')
    expect(out).not.toContain('aria-pressed')
    expect(out).not.toContain('stat-note')
  })
  it('note renders; empty note renders nothing', () => {
    expect(html(createElement(StatTile, { label: 'L', value: '3', note: 'open' }))).toContain('<span class="stat-note">open</span>')
    expect(html(createElement(StatTile, { label: 'L', value: '3', note: '' }))).not.toContain('stat-note')
  })
  it('tone="bad" adds stat-bad; no tone adds nothing', () => {
    expect(html(createElement(StatTile, { label: 'L', value: 1, tone: 'bad' }))).toContain('class="stat-tile stat-bad"')
    expect(html(createElement(StatTile, { label: 'L', value: 1, tone: undefined }))).toContain('class="stat-tile"')
  })
  it('onClick without pressed: a button with no aria-pressed', () => {
    const out = html(createElement(StatTile, { label: 'L', value: 1, onClick: () => undefined }))
    expect(out).toContain('<button type="button" class="stat-tile stat-act"')
    expect(out).not.toContain('aria-pressed')
  })
  it('pressed true / false: aria-pressed reflects it, "on" only when true', () => {
    const on = html(createElement(StatTile, { label: 'L', value: 1, pressed: true, onClick: () => undefined }))
    const off = html(createElement(StatTile, { label: 'L', value: 1, pressed: false, onClick: () => undefined }))
    expect(on).toContain('aria-pressed="true"')
    expect(on).toContain('stat-tile on stat-act')
    expect(off).toContain('aria-pressed="false"')
    expect(off).not.toContain(' on ')
  })
  it('href + onClick: an anchor that keeps both (the Home jump links)', () => {
    const onClick = vi.fn()
    const tree = StatTile({ label: 'Visits', value: 2, href: '#md-visits', onClick }) as ReactElement<{ href: string; onClick: unknown }>
    expect(tree.type).toBe('a')
    expect(tree.props.href).toBe('#md-visits')
    expect(tree.props.onClick).toBe(onClick)
    expect(html(tree)).not.toContain('aria-pressed')
  })
  it('a label node (icon + text) renders inside stat-label', () => {
    const out = html(createElement(StatTile, { label: createElement('span', { className: 'inv-ic' }, 'i'), value: 1 }))
    expect(out).toContain('<span class="stat-label"><span class="inv-ic">i</span></span>')
  })
  it('Home overdue tile turns bad only when there is something overdue', () => {
    expect(read('pages/Homes.tsx')).toContain("tone={overdueCount ? 'bad' : undefined}")
  })
})

describe('Segmented disabled (AC 6)', () => {
  const options = [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }]
  it('disabled puts disabled on every segment (the browser then fires no click, so no onChange)', () => {
    const out = html(createElement(Segmented, { label: 'Range', options, value: 'a', onChange: () => undefined, disabled: true }))
    expect(out.match(/<button[^>]*disabled=""/g)).toHaveLength(2)
  })
  it('not disabled: no disabled attribute; the selected one is aria-pressed', () => {
    const out = html(createElement(Segmented, { label: 'Range', options, value: 'b', onChange: () => undefined }))
    expect(out).not.toContain('disabled')
    expect(out).toContain('aria-pressed="true" class="on"')
  })
  it('empty options render an empty labelled group', () => {
    expect(html(createElement(Segmented, { label: 'Range', options: [], value: '', onChange: () => undefined }))).toBe('<div class="seg ds-seg" role="group" aria-label="Range"></div>')
  })
  it('the Meta date range is disabled while busy', () => {
    expect(read('pages/MetaCampaigns.tsx')).toMatch(/<Segmented label="Date range" disabled=\{busy\}/)
  })
})

describe('ConfirmDialog replacing confirm() (AC 3)', () => {
  type Btn = ReactElement<{ onClick: () => void; className: string; disabled?: boolean; children: ReactNode }>
  const parts = (props: Partial<Parameters<typeof ConfirmDialog>[0]> = {}) => {
    const onConfirm = vi.fn()
    const onCancel = vi.fn()
    const tree = ConfirmDialog({ title: 'Delete', body: 'x', confirmLabel: 'Delete it', onConfirm, onCancel, ...props } as never) as ReactElement<{ onClose: () => void; footer: ReactElement<{ children: Btn[] }>; dirty: boolean }>
    const [cancel, confirm] = tree.props.footer.props.children
    return { tree, cancel, confirm, onConfirm: (props.onConfirm as typeof onConfirm) ?? onConfirm, onCancel: (props.onCancel as typeof onCancel) ?? onCancel }
  }
  it('Cancel calls onCancel only; the action never runs', () => {
    const { cancel, onConfirm, onCancel } = parts()
    cancel.props.onClick()
    expect(onCancel).toHaveBeenCalledTimes(1)
    expect(onConfirm).not.toHaveBeenCalled()
  })
  it('Escape / X / backdrop map to onCancel and never ask "Discard changes?"', () => {
    const { tree, onCancel } = parts()
    expect(tree.props.onClose).toBe(onCancel)
    expect(tree.props.dirty).toBe(false)
  })
  it('Confirm calls onConfirm once per click', () => {
    const { confirm, onConfirm } = parts()
    confirm.props.onClick()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })
  it('destructive gives the danger class; non-destructive does not', () => {
    expect(parts({ destructive: true }).confirm.props.className).toBe('btn pri danger')
    expect(parts().confirm.props.className).toBe('btn pri')
  })
  it('busy disables both buttons', () => {
    const { cancel, confirm } = parts({ busy: true })
    expect(cancel.props.disabled).toBe(true)
    expect(confirm.props.disabled).toBe(true)
  })
  it('server render: role=dialog, labelled title, verb label (never "OK")', () => {
    const out = html(createElement(ConfirmDialog, { title: 'Delete notice', body: 'b', confirmLabel: 'Delete notice', destructive: true, onConfirm: () => undefined, onCancel: () => undefined }))
    expect(out).toContain('role="dialog"')
    expect(out).toContain('aria-modal="true"')
    expect(out).toContain('class="btn pri danger"')
    expect(out).not.toMatch(/>OK</)
  })

  const SITES: [string, string, RegExp, RegExp][] = [
    ['hr/NoticesCard.tsx', 'Delete notice', /onConfirm=\{\(\) => void remove\(deleting\)\}/, /onCancel=\{\(\) => setDeleting\(null\)\}/],
    ['hr/pages/EmployeeFile.tsx', 'Delete document', /onConfirm=\{\(\) => void remove\(deleting\)\}/, /onCancel=\{\(\) => setDeleting\(null\)\}/],
    ['hr/pages/EmployeeFile.tsx', 'Delete asset record', /onConfirm=\{\(\) => void removeAsset\(deletingAsset\)\}/, /onCancel=\{\(\) => setDeletingAsset\(null\)\}/],
    ['hr/pages/MyHr.tsx', 'Submit resignation', /onConfirm=\{\(\) => void submit\(\)\}/, /onCancel=\{\(\) => setConfirming\(false\)\}/],
  ]
  for (const [file, title, confirmCall, cancelCall] of SITES) {
    it(`${title} (${file}): destructive, Cancel only clears state, Confirm runs the action`, () => {
      const tag = confirmTag(file, title)
      expect(tag).toMatch(/\bdestructive\b/)
      expect(tag).toMatch(confirmCall)
      expect(tag).toMatch(cancelCall)
    })
  }
  it('the action closes the dialog first, so a second click cannot run it again', () => {
    expect(read('hr/NoticesCard.tsx')).toMatch(/const remove = async \(id: string\) => \{ setDeleting\(null\);/)
    expect(read('hr/pages/EmployeeFile.tsx')).toMatch(/const remove = async \(item: \{ path: string \}\) => \{\s*setDeleting\(null\)/)
    expect(read('hr/pages/MyHr.tsx')).toMatch(/const submit = async \(\) => \{\s*setConfirming\(false\)\s*setBusy\(true\)/)
  })
  it('no native confirm() is left in the migrated files', () => {
    for (const file of ['hr/NoticesCard.tsx', 'hr/pages/EmployeeFile.tsx', 'hr/pages/MyHr.tsx', 'crm/RecordWorkspace.tsx']) {
      expect(read(file), file).not.toMatch(/(?<![\w.$])(?:window\.)?confirm\(/)
    }
  })
  it('the note delete uses Undo, not a confirm', () => {
    expect(read('crm/RecordWorkspace.tsx')).toContain("const remove = () => ctl.remove(entry.id)")
  })
})

describe('Dialogs replacing .ov overlays (AC 2)', () => {
  it('busy Dialog: the Close button is disabled in the markup', () => {
    const out = html(createElement(Dialog, { title: 'T', onClose: () => undefined, busy: true, children: 'x' }))
    expect(out).toMatch(/<button type="button" class="ico dlg-x" aria-label="Close" disabled=""/)
  })
  it('idle Dialog: Close is enabled', () => {
    expect(html(createElement(Dialog, { title: 'T', onClose: () => undefined, children: 'x' }))).not.toContain('disabled=""')
  })

  // [file, title expression, Save-button guard that must be there]
  const BUSY: [string, string, RegExp][] = [
    ['pages/RecordPage.tsx', '"Convert to deal"', /busy=\{convertSave\.busy\}/],
    ['pages/RecordPage.tsx', '"Archive lead"', /busy=\{deleteSave\.busy\}/],
    ['pages/Homes.tsx', '{`Offboard ${user.name}`}', /busy=\{busy\}/],
    ['hr/pages/Employees.tsx', '"Add employee"', /disabled=\{busy\}/],
    ['hr/pages/Employees.tsx', '"Import employees from CSV"', /disabled=\{busy \|\| !ok\.length\}/],
    ['hr/pages/Recruitment.tsx', '"Add candidate"', /disabled=\{busy\}/],
    ['hr/pages/Recruitment.tsx', '{`Create employee: ${candidate.name}`}', /disabled=\{busy\}/],
    ['hr/pages/Recruitment.tsx', '{`Schedule interview: ${candidate.name}`}', /disabled=\{busy\}/],
    ['hr/pages/Attendance.tsx', '{`${person.name} - ${fmtDate(date)}`}', /disabled=\{busy\}/],
  ]
  for (const [file, title, guard] of BUSY) {
    it(`${title} (${file}): Dialog gets busy and the save button is guarded`, () => {
      const tag = dialogTag(file, title)
      expect(tag).toMatch(/\sbusy=\{/)
      expect(tag).toMatch(guard)
    })
  }

  const ERRORS: [string, RegExp][] = [
    ['pages/RecordPage.tsx', /\{convertSave\.error && <Banner tone="bad">/],
    ['pages/RecordPage.tsx', /\{deleteSave\.error && <Banner tone="bad">/],
    ['pages/Homes.tsx', /\{error && <Banner tone="bad">\{error\}<\/Banner>\}\s*<\/Dialog>/],
    ['crm/RecordWorkspace.tsx', /\{error && <Banner tone="bad">\{error\}<\/Banner>\}/],
    ['pages/Tasks.tsx', /\{feedbackErrors\.save && <Banner tone="bad">/],
    ['pages/Tasks.tsx', /\{feedbackErrors\[key\] && <small className="ds-error" role="alert">/],
    ['pages/Rates.tsx', /errors\.slice\(0, 5\)\.map\(error => <Banner tone="bad"/],
    ['pages/Rates.tsx', /\{conflict && <Banner tone="warn">/],
    ['hr/pages/Employees.tsx', /\{preview\?\.headerError && <Banner tone="bad">/],
  ]
  for (const [file, pattern] of ERRORS) {
    it(`errors still show: ${file} ${pattern.source.slice(0, 40)}`, () => expect(read(file)).toMatch(pattern))
  }
  it('Banner tone="bad" is announced (role=alert); warn is a status', async () => {
    const { Banner } = await import('./ui/Banner')
    expect(html(createElement(Banner, { tone: 'bad', children: 'x' }))).toContain('role="alert"')
    expect(html(createElement(Banner, { tone: 'warn', children: 'x' }))).toContain('role="status"')
  })
  it('no hand-built .ov overlay is left in the migrated files', () => {
    for (const file of ['crm/RecordWorkspace.tsx', 'pages/RecordPage.tsx', 'pages/Tasks.tsx', 'pages/Homes.tsx', 'pages/LeadStatuses.tsx', 'pages/AccessModals.tsx', 'pages/UnitCostSheet.tsx', 'hr/pages/Employees.tsx', 'hr/pages/Recruitment.tsx', 'hr/pages/Attendance.tsx']) {
      expect(read(file), file).not.toContain('className="ov')
    }
  })
  it('Archive (no fields) may skip the discard prompt', () => {
    expect(dialogTag('pages/RecordPage.tsx', '"Archive lead"')).toContain('dirty={false}')
  })

  // BUG crm/RecordWorkspace.tsx:228 - ComposeModal passes dirty={false}, so Escape, the X and a backdrop tap throw away a typed
  // WhatsApp/email message with no "Discard changes?" prompt. Fix: drop dirty={false} (Dialog then tracks typing) or pass dirty={text.trim() !== ''}.
  it('Compose: an edited message is not lost on Escape/Close without the prompt', () => {
    expect(dialogTag('crm/RecordWorkspace.tsx', "{`${channel === 'whatsapp' ? 'WhatsApp' : 'Email'} to ${String(record[ctl.config.titleKey])}`}")).not.toContain('dirty={false}')
  })
  // BUG pages/Tasks.tsx:112 - Visit feedback is a form (required lead fields + custom fields) but passes dirty={false}; Escape/X/backdrop
  // drop everything entered. Fix: remove dirty={false}, or dirty={Object.keys(entered).length + Object.keys(leadEntered).length > 0}.
  it('Visit feedback: entered answers are not lost on Escape/Close without the prompt', () => {
    expect(dialogTag('pages/Tasks.tsx', '{`Visit feedback: ${feedback.lead}`}')).not.toContain('dirty={false}')
  })
})

describe('Inventory FilterBar / Select (AC 7)', () => {
  const inventory = read('pages/Inventory.tsx')
  it('every filter Select is bound to the state the list filters on', () => {
    for (const [label, state, setter] of [['Availability', 'availability', 'setAvailability'], ['Facing', 'facing', 'setFacing'], ['Villa area', 'area', 'setArea'], ['Owner party', 'owner', 'setOwner'], ['Villa type', 'typeFilter', 'setTypeFilter'], ['Tag', 'tag', 'setTag']]) {
      expect(inventory, label).toContain(`<Select label="${label}" hideLabel value={${state}} onChange={${setter}}`)
      expect(inventory, state).toMatch(new RegExp(`\\(!${state} \\|\\|`))
    }
  })
  it('each filter keeps an "All" option with the empty value', () => {
    for (const all of ['Availability: All', 'Facing: All', 'Villa Area: All', 'Owner: All', 'Type: All', 'Tag: All']) {
      expect(inventory).toContain(`{ value: '', label: '${all}' }`)
    }
  })
  it('Select hands the chosen string to onChange (no event object)', () => {
    expect(read('ui/Select.tsx')).toContain('onChange={event => onChange(event.target.value)}')
  })
  it('the removed "Filters (n)" toggle left no hidden-on-phone state behind', () => {
    expect(inventory).not.toContain('filtersOpen')
    expect(inventory).not.toContain('inv-filter-toggle')
    expect(inventory).toContain('<FilterBar label="Filters">')
  })
  it('no stylesheet hides the filter bar (or the old .inv-filters) on any width', () => {
    const css = walk(SRC).filter(file => file.endsWith('.css'))
    const hiding = css.flatMap(file => [...readFileSync(file, 'utf8').matchAll(/([^{}]*(?:\.ds-filters|\.inv-filters)[^{}]*)\{([^}]*)\}/g)]
      .filter(match => /display:\s*none|visibility:\s*hidden|max-height:\s*0/.test(match[2])).map(match => `${rel(file)}: ${match[1].trim()}`))
    expect(hiding).toEqual([])
  })
})

describe('Kiosk --kline rename (AC 8)', () => {
  const gre = () => walk(join(SRC, 'gre')).filter(file => /\.(css|tsx?)$/.test(file) && !/\.test\.tsx?$/.test(file))
  it('no var(--line) without a fallback is left in gre/', () => {
    const left = gre().flatMap(file => [...readFileSync(file, 'utf8').matchAll(/var\(--line\s*\)/g)].map(() => rel(file)))
    expect(left).toEqual([])
  })
  it('the kiosk no longer defines --line, and every --kline use is defined', () => {
    const css = read('gre/greDesk.css')
    expect(css).not.toMatch(/(^|[;{\s])--line\s*:/)
    expect(css).toMatch(/--kline\s*:/)
  })
})

describe('HR breakpoint 900 -> 600 (AC 9)', () => {
  const hrCss = () => readdirSync(join(SRC, 'styles')).filter(name => /^hr.*\.css$/.test(name)).map(name => `styles/${name}`)
  it('hr.css has no 900px query', () => expect(read('styles/hr.css')).not.toMatch(/(?:min|max)-width:\s*(?:899|900)px/))
  // BUG styles/hr-payroll.css:15 and styles/hr-exits.css:18 still use @media(min-width:900px) (DESIGN-SYSTEM.md: "No 640, 700, 900").
  // Between 601 and 899 px the payroll/exit rows now get neither the phone rules nor the desktop grid.
  // Fix: change both to @media(min-width:601px) to pair with hr.css max-width:600px, then drop their e-breakpoint allowance in ds-baseline.json.
  it('no 900px query is left in any HR stylesheet', () => {
    const left = hrCss().filter(file => /(?:min|max)-width:\s*(?:899|900)px/.test(read(file)))
    expect(left).toEqual([])
  })
})

// --- guard (AC 10): same counting rules as styles/designSystem.guard.test.ts ---
const walk = (dir: string): string[] => readdirSync(dir).flatMap(name => {
  const path = join(dir, name)
  return statSync(path).isDirectory() ? (name === 'node_modules' ? [] : walk(path)) : /^zz-.*-probe\./.test(name) ? [] : [path]
})
const rel = (file: string) => relative(SRC, file).split('\\').join('/')

describe('design-system guard baseline (AC 10)', () => {
  const HEX = /#[0-9a-fA-F]{3,8}\b/g
  const ALLOWED = new Set([600, 601, 1100, 1101])
  const n = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length
  const noKiosk = (text: string, file: string) => file === 'gre/greDesk.css' ? text.replace(/\.gre-desk\{[^}]*\}/, '') : text
  const buttonTags = (text: string) => {
    const tags: string[] = []
    for (let at = text.indexOf('<button'); at >= 0; at = text.indexOf('<button', at + 1)) tags.push(openTag(text, at))
    return tags
  }
  const RULES: Record<string, { scope: (f: string) => boolean; count: (t: string, f: string) => number }> = {
    'a-raw-colour-css': { scope: f => f.endsWith('.css'), count: (t, f) => f === 'styles/tokens.css' ? 0 : n(noKiosk(t, f), HEX) + n(noKiosk(t, f), /(?:rgba?|hsla?)\(/g) },
    'b-raw-colour-tsx': { scope: f => /\.tsx?$/.test(f), count: (t, f) => f === 'theme.ts' || f === 'pages/siteMapSvg.ts' ? 0 : n(t, HEX) },
    'c-native-dialog': { scope: f => /\.tsx?$/.test(f), count: (t, f) => f.startsWith('ui/') ? 0 : n(t, /(?<![A-Za-z0-9_$.])(?:(?:window|globalThis)(?:\.|\[['"]))?(?:confirm|prompt|alert)(?:['"]\])?\(/g) },
    'd-hand-built-overlay': { scope: f => /\.tsx?$/.test(f), count: (t, f) => f.startsWith('ui/') ? 0 : n(t, /className="ov/g) },
    'e-breakpoint': { scope: f => /\.(css|tsx?)$/.test(f), count: t => [...(t.match(/@media[^{]*/g) ?? []), ...(t.match(/matchMedia\(\s*['"`][^'"`]*/g) ?? [])].flatMap(q => [...q.matchAll(/(?:min|max)-width:\s*(\d+(?:\.\d+)?)(px|em|rem)/g)]).filter(m => !ALLOWED.has(Number(m[1]) * (m[2] === 'px' ? 1 : 16))).length },
    'f-icon-button-label': { scope: f => f.endsWith('.tsx'), count: t => buttonTags(t).filter(tag => /className=\{?["'`][^"'`]*\bico\b/.test(tag) && !/\b(?:aria-label|aria-labelledby|title)=/.test(tag)).length },
    'g-font-size-px': { scope: f => f.endsWith('.css'), count: (t, f) => f === 'styles/tokens.css' ? 0 : n(t, /font-size:\s*\d+(?:\.\d+)?px/g) },
    'h-inline-style': { scope: f => f.endsWith('.tsx'), count: t => n(t, /style=\{\{/g) },
  }
  const files = walk(SRC).map(rel).filter(name => !/\.test\.tsx?$/.test(name))
  const current = (rule: string, file: string) => (files.includes(file) && RULES[rule].scope(file) ? RULES[rule].count(read(file), file) : 0)
  const baseline: Record<string, Record<string, number>> = JSON.parse(read('styles/ds-baseline.json'))

  it('every baseline rule id is a known rule', () => expect(Object.keys(baseline).filter(id => !RULES[id])).toEqual([]))
  it('no allowance is kept for a file that is now at 0 (or deleted)', () => {
    const stale = Object.entries(baseline).flatMap(([rule, allowed]) => Object.keys(allowed).filter(file => RULES[rule] && current(rule, file) === 0).map(file => `${rule} ${file}`))
    expect(stale).toEqual([])
  })
  it('no allowance is above the current count (ratchet is tight)', () => {
    const loose = Object.entries(baseline).flatMap(([rule, allowed]) => Object.entries(allowed).filter(([file, count]) => RULES[rule] && current(rule, file) < count).map(([file, count]) => `${rule} ${file}: ${current(rule, file)} < ${count}`))
    expect(loose).toEqual([])
  })
  it('the guard passes on the current tree (no file above its allowance)', () => {
    const over = Object.keys(RULES).flatMap(rule => files.filter(file => RULES[rule].scope(file)).map(file => [file, current(rule, file)] as const)
      .filter(([file, count]) => count > (baseline[rule]?.[file] ?? 0)).map(([file, count]) => `${rule} ${file}: ${count}`))
    expect(over).toEqual([])
  })
  it('the migrated Phase 2 files have no native dialog and no .ov', () => {
    expect(baseline['d-hand-built-overlay']).toEqual({})
    for (const file of ['hr/NoticesCard.tsx', 'hr/pages/EmployeeFile.tsx', 'hr/pages/MyHr.tsx', 'crm/RecordWorkspace.tsx']) expect(baseline['c-native-dialog'][file], file).toBeUndefined()
  })
})

