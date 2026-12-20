// Edge cases for UI/UX round 2, Package A (plan-ux-2.md UX2-A1..A13). Node only, no DOM: pure helpers are called
// directly; inline App.tsx / RecordPage.tsx logic is extracted from source and evaluated so the shipped code runs.
// it.fails marks a confirmed bug: the test states the correct behaviour and fails today.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS, type ConfigItem } from '../functions/src/crm/listsLib'
import { DEFAULT_SCHEDULING } from '../functions/src/crm/schedulingLib'
import { isErrorToast } from './auth/SyncNotice'
import { DEFAULT_FOLLOW_UP_SHORTCUTS, sanitizeFollowUpShortcuts, sanitizeQuickItems, DEFAULT_CALL_OUTCOMES } from './crm/crmSettings'
import { followUpDay } from './crm/followUp'
import { balanceOf, MAX_REFERENCE, paymentChanges, paymentProblem, paymentUndo, type PaymentInput } from './crm/paymentRecord'
import { dateWindow } from './crm/recordConfig'
import { RecordPaymentDialog } from './crm/RecordPaymentDialog'
import { buildScheduledRow, type ScheduleInput } from './crm/schedule'
import { scheduleErrorField } from './crm/scheduleFields'
import { whenLabel } from './crm/whenLabel'
import * as D from './data'
import { PAYMENTS_STORE } from './data/records'
import { fromInput, inr, inrExact } from './data/util'
import { EmptyState } from './ui'

type Row = Record<string, any>
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const app = read('./App.tsx')
const recordPage = read('./pages/RecordPage.tsx')
const css = read('./styles.css')
const between = (source: string, start: string, end: string, from = 0) => {
  const at = source.indexOf(start, from)
  expect(at, `missing: ${start}`).toBeGreaterThanOrEqual(0)
  const stop = source.indexOf(end, at + start.length)
  expect(stop, `missing end: ${end}`).toBeGreaterThan(at)
  return source.slice(at + start.length, stop)
}
// Drops TypeScript non-null assertions (`cfg.statusKey!`) so the extracted code runs as plain JS.
const js = (code: string) => code.replace(/(\w)!(?=[\]).,;])/g, '$1')
// eslint-disable-next-line no-new-func
const fn = (params: string[], body: string) => new Function(...params, body)

const IST = (local: string) => new Date(`${local}+05:30`)
const NOW = IST('2026-12-20T10:00:00')
const MODES = DEFAULT_LISTS.paymentModes
const MODE = MODES[0].id
const base: Row = { id: 'P-1', booking: 'B-7', customer: 'Asha Rao', milestone: D.MILESTONES[0], amount: 1000, paid: 0, status: 'Due', due: '2099-01-10T00:00:00.000Z', mode: MODE, paidOn: '', reference: '' }
const pay = (amount: number, extra: Partial<PaymentInput> = {}): PaymentInput => ({ amount, mode: MODE, reference: '', date: '2026-12-19', ...extra })

// ---------------------------------------------------------------- A4 money
describe('A4 paymentProblem: amounts', () => {
  it.each([[0], [-1], [-0.01], [Number.NaN], [Number.POSITIVE_INFINITY], [Number('abc')], [Number('')]])('rejects %s', amount =>
    expect(paymentProblem(base, pay(amount), NOW)).toBe('Enter the amount received'))
  it('accepts a part payment and exactly the balance', () => {
    expect(paymentProblem(base, pay(1), NOW)).toBe('')
    expect(paymentProblem(base, pay(1000), NOW)).toBe('')
  })
  it('rejects one rupee over the balance, with the balance in Indian grouping', () => {
    const big = { ...base, amount: 42932480, paid: 0 }
    expect(paymentProblem(big, pay(42932481), NOW)).toBe('Amount is more than the balance due (4,29,32,480)')
  })
  it('an overpaid or fully paid milestone takes no further payment', () => {
    expect(balanceOf({ ...base, paid: 1200 })).toBe(0)
    expect(paymentProblem({ ...base, paid: 1200 }, pay(1), NOW)).toMatch(/balance due \(0\)/)
  })
  it('string and missing amount/paid are read as numbers', () => {
    expect(balanceOf({ amount: '1000', paid: '250' })).toBe(750)
    expect(balanceOf({ amount: 1000 })).toBe(1000)
    expect(balanceOf({})).toBe(0)
  })
  it('a second part payment is checked against the remaining balance', () => {
    const after = { ...base, ...paymentChanges(base, pay(400), NOW) }
    expect(paymentProblem(after, pay(600), NOW)).toBe('')
    expect(paymentProblem(after, pay(601), NOW)).toMatch(/balance/)
  })
})

describe('A4 paise', () => {
  // Bug: balanceOf rounds to whole rupees, so a balance with paise can neither be paid exactly nor reach Paid.
  it('a milestone of ₹1,500.14 can be paid in full in two parts and ends Paid', () => {
    const row = { ...base, amount: 1500.14 }
    expect(paymentProblem(row, pay(1000.01), NOW)).toBe('')
    const after = { ...row, ...paymentChanges(row, pay(1000.01), NOW) }
    expect(paymentProblem(after, pay(500.13), NOW)).toBe('')
    expect(paymentChanges(after, pay(500.13), NOW).status).toBe('Paid')
  })
  it('a balance of ₹1,000.40 accepts ₹1,000.40', () => expect(paymentProblem({ ...base, amount: 1000.4 }, pay(1000.4), NOW)).toBe(''))
  it('a balance of ₹1,000.50 rejects ₹1,001 (more than due)', () => expect(paymentProblem({ ...base, amount: 1000.5 }, pay(1001), NOW)).not.toBe(''))
  it('an amount below one paisa or with more than two decimals is refused', () => expect(paymentProblem(base, pay(0.001), NOW)).not.toBe(''))
  it('a milestone left with less than one rupee unpaid is not stuck at balance 0 while still Due', () => {
    const row = { ...base, amount: 1000.4, paid: 1000, status: 'Due' }
    expect(balanceOf(row) > 0 || paymentChanges(row, pay(0.4), NOW).status === 'Paid').toBe(true)
    expect(paymentProblem(row, pay(0.4), NOW)).toBe('')
  })
  // Bug: inr() rounds to rupees, so the review and the "Record ₹X received" button misstate a paise amount.
  it('the review text shows the exact amount for a paise payment', () => expect(inrExact(1000.5)).toBe('₹1,000.50'))
})

describe('A4 Indian grouping in the review text', () => {
  it.each([[0, '₹0'], [999, '₹999'], [1000, '₹1,000'], [99999, '₹99,999'], [100000, '₹1,00,000'], [42932480, '₹4,29,32,480'], [1e9, '₹1,00,00,00,000']])('inr(%s) = %s', (n, text) => expect(inr(n)).toBe(text))
})

describe('A4 paymentProblem: mode, date, reference', () => {
  it('needs a mode', () => expect(paymentProblem(base, pay(10, { mode: '' }), NOW)).toMatch(/mode/))
  it.each(['', '19-12-2026', '2026/12/19', 'x', '2026-13-01'])('rejects date %j', date => expect(paymentProblem(base, pay(10, { date }), NOW)).toMatch(/date received/i))
  it('rejects an impossible calendar date (30 Feb rolls over to 2 Mar)', () => expect(paymentProblem(base, pay(10, { date: '2026-02-30' }), NOW)).not.toBe(''))
  it('IST day boundary: at 23:59 IST tomorrow is future, at 00:00 IST it is today', () => {
    expect(paymentProblem(base, pay(10, { date: '2026-12-21' }), IST('2026-12-20T23:59:00'))).toMatch(/future/)
    expect(paymentProblem(base, pay(10, { date: '2026-12-21' }), IST('2026-12-21T00:00:00'))).toBe('')
    // 20:00 UTC on the 20th is already the 21st in India
    expect(paymentProblem(base, pay(10, { date: '2026-12-21' }), new Date('2026-12-20T20:00:00Z'))).toBe('')
  })
  it('reference: 60 characters pass, 61 fail, surrounding spaces do not count', () => {
    expect(paymentProblem(base, pay(10, { reference: 'U'.repeat(MAX_REFERENCE) }), NOW)).toBe('')
    expect(paymentProblem(base, pay(10, { reference: 'U'.repeat(MAX_REFERENCE + 1) }), NOW)).toMatch(/at most 60/)
    expect(paymentProblem(base, pay(10, { reference: `  ${'U'.repeat(MAX_REFERENCE)}  ` }), NOW)).toBe('')
  })
})

describe('A4 paymentChanges', () => {
  it('received date is noon IST of that day, whatever the clock', () => expect(paymentChanges(base, pay(10, { date: '2026-12-20' }), IST('2026-12-20T23:59:00')).paidOn).toBe('2026-12-20T06:30:00.000Z'))
  it('blank or invalid due date keeps a part payment Due', () => {
    expect(paymentChanges({ ...base, due: '' }, pay(10), NOW).status).toBe('Due')
    expect(paymentChanges({ ...base, due: 'x' }, pay(10), NOW).status).toBe('Due')
  })
  it('due an hour ago makes a part payment Overdue; full payment is Paid regardless', () => {
    const due = new Date(NOW.getTime() - 3600000).toISOString()
    expect(paymentChanges({ ...base, due }, pay(10), NOW).status).toBe('Overdue')
    expect(paymentChanges({ ...base, due }, pay(1000), NOW).status).toBe('Paid')
  })
  it('reference is trimmed; empty reference stays empty', () => {
    expect(paymentChanges(base, pay(10, { reference: '  CHQ 0042 ' }), NOW).reference).toBe('CHQ 0042')
    expect(paymentChanges(base, pay(10), NOW).reference).toBe('')
  })
  it('paymentUndo fills missing reference/paidOn with blanks and keeps Overdue', () => {
    expect(paymentUndo({ paid: '300', status: 'Overdue', mode: MODE })).toEqual({ paid: 300, status: 'Overdue', mode: MODE, reference: '', paidOn: '' })
  })
})

describe('A4 PAYMENT_SCHEMA keeps what a payment writes', () => {
  const start = () => PAYMENTS_STORE.add(PAYMENTS_STORE.empty, base)
  const get = (doc: ReturnType<typeof start>) => PAYMENTS_STORE.merge(doc).find(row => row.id === 'P-1') as Row
  it('reference, paidOn, mode, paid and status survive the store', () => {
    const changes = paymentChanges(base, pay(400, { reference: 'UTR123456789', mode: MODES[1].id }), NOW)
    const row = get(PAYMENTS_STORE.patch(start(), 'P-1', changes))
    expect(row).toMatchObject({ paid: 400, status: 'Due', reference: 'UTR123456789', mode: MODES[1].id, paidOn: changes.paidOn })
  })
  it('a 60-character reference is stored whole', () => {
    const reference = 'R'.repeat(MAX_REFERENCE)
    expect(get(PAYMENTS_STORE.patch(start(), 'P-1', { reference })).reference).toBe(reference)
  })
  it('every default payment mode id is accepted by the schema', () => {
    for (const item of MODES) expect(get(PAYMENTS_STORE.patch(start(), 'P-1', { mode: item.id })).mode).toBe(item.id)
  })
  it('an admin-added mode id (c-xxxx) is accepted', () => expect(get(PAYMENTS_STORE.patch(start(), 'P-1', { mode: 'c-wire01' })).mode).toBe('c-wire01'))
})

// Drawer logic from App.tsx, run against the real records store.
const drawerSrc = app.slice(app.indexOf('function Drawer('))
const confirmPaymentBody = js(between(drawerSrc, 'const confirmPayment = (input: PaymentInput) => {', '\n  }\n'))
const changeStatusBody = js(between(drawerSrc, 'const changeStatus = (status: string) => {', '\n  }\n'))
const amountCommitBody = between(drawerSrc, 'onCommit={value => { const amount = Number(value);', ' }} />')
const amountTitleAt = drawerSrc.indexOf('title="Change the amount of a paid milestone?"')
const amountBodyTpl = between(drawerSrc, 'body={`', '`}', amountTitleAt)
const amountConfirmBody = between(drawerSrc, 'onConfirm={() => {', '}} onCancel', amountTitleAt)

function harness(row0: Row) {
  let doc = PAYMENTS_STORE.add(PAYMENTS_STORE.empty, row0)
  const current = () => PAYMENTS_STORE.merge(doc).find(row => row.id === row0.id) as Row
  const writes: Row[] = []
  const toasts: { message: string; action?: { label: string; run: () => void } }[] = []
  const actions = { patch: (id: string, changes: Row) => { writes.push(changes); doc = PAYMENTS_STORE.patch(doc, id, changes) } }
  const patch = (changes: Row) => actions.patch(row0.id, changes)
  const notify = (message: string, action?: { label: string; run: () => void }) => { toasts.push({ message, action }) }
  const ui = { paying: false, undoing: null as Row | null, amountChange: null as number | null }
  const cfg = { id: 'payments', statusKey: 'status' }
  const confirmPayment = (input: PaymentInput) => fn(['row', 'paymentUndo', 'paymentChanges', 'patch', 'setPaying', 'notify', 'inrExact', 'actions', 'input'], confirmPaymentBody)(current(), paymentUndo, paymentChanges, patch, (v: boolean) => { ui.paying = v }, notify, inrExact, actions, input)
  const changeStatus = (status: string) => fn(['cfg', 'row', 'patch', 'setPaying', 'setUndoing', 'status'], changeStatusBody)(cfg, current(), patch, (v: boolean) => { ui.paying = v }, (v: Row | null) => { ui.undoing = v }, status)
  const commitAmount = (value: string) => fn(['row', 'patch', 'setAmountChange', 'value'], `const amount = Number(value);${amountCommitBody}`)(current(), patch, (v: number) => { ui.amountChange = v }, value)
  const amountBody = (amountChange: number) => fn(['row', 'inrExact', 'amountChange'], `return \`${amountBodyTpl}\``)(current(), inrExact, amountChange) as string
  const confirmAmount = (amountChange: number) => fn(['row', 'patch', 'amountChange', 'setAmountChange'], amountConfirmBody)(current(), patch, amountChange, () => { ui.amountChange = null })
  return { current, writes, toasts, ui, patch, confirmPayment, changeStatus, commitAmount, amountBody, confirmAmount }
}
const money = (row: Row) => ({ paid: row.paid, status: row.status, paidOn: row.paidOn ?? '', reference: row.reference ?? '', mode: row.mode })

describe('A4 drawer: record and undo', () => {
  it('the toast states the amount in Indian grouping and offers Undo', () => {
    const h = harness({ ...base, amount: 42932480 })
    h.confirmPayment(pay(42932480))
    expect(h.toasts[0].message).toBe('Recorded ₹4,29,32,480 for Asha Rao')
    expect(h.toasts[0].action?.label).toBe('Undo')
    expect(h.current().status).toBe('Paid')
  })
  it('Undo restores the exact previous status, paid amount, date, reference and mode', () => {
    const h = harness(base)
    const before = money(h.current())
    h.confirmPayment(pay(1000, { reference: 'UTR9', mode: MODES[2].id }))
    expect(h.current()).toMatchObject({ paid: 1000, status: 'Paid', reference: 'UTR9' })
    h.toasts[0].action!.run()
    expect(money(h.current())).toEqual(before)
    expect(h.toasts[1].message).toBe('Payment undone')
  })
  it('after a second payment, its Undo returns to the state after the first payment, not to zero', () => {
    const h = harness(base)
    h.confirmPayment(pay(400, { reference: 'UTR-A' }))
    const afterFirst = money(h.current())
    h.confirmPayment(pay(600, { reference: 'UTR-B', date: '2026-12-20' }))
    expect(h.current()).toMatchObject({ paid: 1000, status: 'Paid', reference: 'UTR-B' })
    h.toasts[1].action!.run()
    expect(money(h.current())).toEqual(afterFirst)
    expect(afterFirst).toMatchObject({ paid: 400, status: 'Due', reference: 'UTR-A' })
  })
  it('the toast with an action stays 8 s, a plain one 4 s', () => {
    const hook = read('./auth/useSharedDocuments.ts')
    expect(hook).toMatch(/TOAST_ACTION_MS = 8000/)
    expect(hook).toMatch(/TOAST_MS = 4000/)
    expect(hook).toMatch(/action \? \(action\.ms \?\? TOAST_ACTION_MS\) : TOAST_MS/)
  })
})

describe('A4 drawer: status select routes', () => {
  it('choosing Paid never writes; it opens the record-payment form', () => {
    const h = harness({ ...base, paid: 400 })
    h.changeStatus('Paid')
    expect(h.writes).toEqual([])
    expect(h.ui.paying).toBe(true)
  })
  it('moving Paid back to Due asks first, then clears paid, date and reference', () => {
    const h = harness({ ...base, paid: 1000, status: 'Paid', paidOn: '2026-12-19T06:30:00.000Z', reference: 'UTR1' })
    h.changeStatus('Due')
    expect(h.writes).toEqual([])
    expect(h.ui.undoing).toEqual({ status: 'Due', paid: 0, paidOn: '', reference: '' })
    h.patch(h.ui.undoing!)
    expect(money(h.current())).toMatchObject({ paid: 0, status: 'Due', paidOn: '', reference: '' })
  })
  it('moving Paid to Overdue also asks first', () => {
    const h = harness({ ...base, paid: 1000, status: 'Paid' })
    h.changeStatus('Overdue')
    expect(h.writes).toEqual([])
    expect(h.ui.undoing?.status).toBe('Overdue')
  })
  // Bug (App.tsx:625): Due -> Overdue on a part-paid milestone silently wipes the ₹400 already received.
  it('Due -> Overdue on a part-paid milestone keeps the money already received', () => {
    const h = harness({ ...base, paid: 400, paidOn: '2026-12-01T06:30:00.000Z', reference: 'UTR1' })
    h.changeStatus('Overdue')
    expect(h.current()).toMatchObject({ paid: 400, paidOn: '2026-12-01T06:30:00.000Z' })
  })
})

describe('A4 drawer: amount changes', () => {
  it.each(['0', '-5', 'abc', '', ' '])('commit %j writes nothing', value => {
    const h = harness({ ...base, paid: 1000, status: 'Paid' })
    h.commitAmount(value)
    expect(h.writes).toEqual([])
    expect(h.ui.amountChange).toBeNull()
  })
  it('the same amount writes nothing; a paise change on a Due milestone is written', () => {
    const h = harness(base)
    h.commitAmount('1000')
    expect(h.writes).toEqual([])
    h.commitAmount('1000.50')
    expect(h.current().amount).toBe(1000.5)
  })
  it('a Paid milestone asks with old and new amount before changing', () => {
    const h = harness({ ...base, paid: 1000, status: 'Paid' })
    h.commitAmount('1200')
    expect(h.writes).toEqual([])
    expect(h.ui.amountChange).toBe(1200)
    expect(h.amountBody(1200)).toBe('Amount changes from ₹1,000 to ₹1,200. The ₹1,000 already received stays as recorded and the difference becomes due again.')
    h.confirmAmount(1200)
    expect(h.current()).toMatchObject({ amount: 1200, paid: 1000, status: 'Due' })
  })
  // Bug (App.tsx:652): lowering a Paid milestone's amount rewrites `paid` while the dialog says it "stays as recorded".
  it('lowering a Paid amount below what was received does not silently rewrite the received amount', () => {
    const h = harness({ ...base, paid: 1000, status: 'Paid' })
    const body = h.amountBody(800)
    h.confirmAmount(800)
    if (h.current().paid !== 1000) expect(body).not.toContain('stays as recorded')
    else expect(h.current().paid).toBe(1000)
  })
  // Bug (App.tsx:640): on a part-paid Due milestone the amount can drop below `paid` with no confirm; the row is left
  // Due with balance 0, and every further payment is refused.
  it('a Due milestone whose new amount is at or below what was received is not left Due with nothing payable', () => {
    const h = harness({ ...base, paid: 400 })
    h.commitAmount('300')
    const row = h.current()
    if (h.writes.length) expect(row.status === 'Paid' || balanceOf(row) > 0).toBe(true)
  })
})

describe('A4 RecordPaymentDialog (first step, SSR)', () => {
  const modes: ConfigItem[] = [{ ...MODES[0], active: false }, ...MODES.slice(1)]
  const html = (row: Row, list = modes) => renderToStaticMarkup(createElement(RecordPaymentDialog, { row, modes: list, onConfirm: () => {}, onClose: () => {} }))
  it('modes come from lists.paymentModes, active only, in the admin order', () => {
    const out = html(base)
    const shown = [...out.matchAll(/<option value="([^"]*)"/g)].map(match => match[1])
    expect(shown).toEqual(MODES.slice(1).map(item => item.id))
  })
  it('a retired mode on the row is not preselected', () => {
    const out = html({ ...base, mode: MODES[0].id })
    expect(out).not.toMatch(new RegExp(`<option value="${MODES[0].id}" selected`))
  })
  it('amount defaults to the balance, max is the balance, and the balance is grouped', () => {
    const out = html({ ...base, amount: 4293248, paid: 1000000 })
    expect(out).toContain('value="3293248"')
    expect(out).toContain('max="3293248"')
    expect(out).toContain('balance due ₹32,93,248')
  })
  it('the date cannot be after today (IST) and the reference is capped at 60', () => {
    const out = html(base)
    expect(out).toContain(`max="${dateWindow().min}"`)
    expect(out).toContain(`maxLength="${MAX_REFERENCE}"`)
  })
  it('no write path other than the review confirm button', () => {
    const src = read('./crm/RecordPaymentDialog.tsx')
    expect(src.match(/onConfirm\(/g)).toHaveLength(1)
    expect(src).toMatch(/review\s*\n?\s*\? <><button[^]*onConfirm\(/)
  })
})

// ---------------------------------------------------------------- A5 follow-up
describe('A5 followUpDay at IST boundaries', () => {
  it('23:59 IST is still today; 00:00 IST is the next day', () => {
    expect(followUpDay(0, IST('2026-12-20T23:59:59'))).toBe('2026-12-20')
    expect(followUpDay(0, IST('2026-12-21T00:00:00'))).toBe('2026-12-21')
    expect(followUpDay(1, IST('2026-12-20T23:59:59'))).toBe('2026-12-21')
  })
  it('18:29 UTC vs 18:30 UTC flips the India day', () => {
    expect(followUpDay(0, new Date('2026-12-20T18:29:59Z'))).toBe('2026-12-20')
    expect(followUpDay(0, new Date('2026-12-20T18:30:00Z'))).toBe('2026-12-21')
  })
  it('"Today evening" after 18:00 still means today (the follow-up field is a date)', () => {
    const evening = DEFAULT_FOLLOW_UP_SHORTCUTS.find(item => item.id === 'today_evening')!
    expect(followUpDay(evening.days, IST('2026-12-20T21:30:00'))).toBe('2026-12-20')
  })
  it('days 0 and 365 stay inside the date picker window, including across a leap day', () => {
    for (const now of [NOW, IST('2027-03-01T10:00:00'), IST('2028-02-29T10:00:00'), IST('2027-12-31T23:59:00')]) {
      const { min, max } = dateWindow(now)
      expect(followUpDay(0, now)).toBe(min)
      expect(followUpDay(365, now) <= max).toBe(true)
    }
  })
  it('year rollover', () => expect(followUpDay(1, IST('2026-12-31T23:00:00'))).toBe('2027-01-01'))
})

describe('A5 admin lists: shortcuts and outcomes', () => {
  it('days 0 and 365 kept; -1, 366, 1.5 and non-numbers dropped', () => {
    const list = sanitizeFollowUpShortcuts([
      { id: 'a', label: 'A', days: 0, time: '18:00' }, { id: 'b', label: 'B', days: 365, time: '10:00' },
      { id: 'c', label: 'C', days: -1 }, { id: 'd', label: 'D', days: 366 }, { id: 'e', label: 'E', days: 1.5 }, { id: 'f', label: 'F', days: 'x' },
    ])
    expect(list.map(item => [item.id, item.days])).toEqual([['a', 0], ['b', 365]])
  })
  it('invalid times fall back: 24:00 and 9:5 rejected, 23:59 kept', () => {
    const list = sanitizeFollowUpShortcuts([{ id: 'a', label: 'A', days: 1, time: '24:00' }, { id: 'b', label: 'B', days: 1, time: '23:59' }])
    expect(list.map(item => item.time)).toEqual(['10:00', '23:59'])
  })
  it('a known id with no days inherits the default days', () => expect(sanitizeFollowUpShortcuts([{ id: 'next_week', label: 'In a week' }])[0]).toMatchObject({ days: 7, time: '10:00' }))
  it('empty list, all inactive, or not an array falls back to the defaults', () => {
    expect(sanitizeFollowUpShortcuts([])).toEqual(DEFAULT_FOLLOW_UP_SHORTCUTS)
    expect(sanitizeFollowUpShortcuts([{ id: 'a', label: 'A', days: 1, active: false }])).toEqual(DEFAULT_FOLLOW_UP_SHORTCUTS)
    expect(sanitizeFollowUpShortcuts(null)).toEqual(DEFAULT_FOLLOW_UP_SHORTCUTS)
    expect(sanitizeQuickItems({}, DEFAULT_CALL_OUTCOMES)).toEqual(DEFAULT_CALL_OUTCOMES)
  })
  it('fallback copies are fresh objects, so editing them cannot change the defaults', () => {
    const list = sanitizeFollowUpShortcuts(undefined)
    list[0].label = 'changed'
    expect(DEFAULT_FOLLOW_UP_SHORTCUTS[0].label).toBe('Today evening')
  })
  it('duplicate outcome ids keep the first; an inactive outcome stays in the list for old entries', () => {
    const list = sanitizeQuickItems([{ id: 'rnr', label: 'RNR', active: false }, { id: 'ok', label: 'Connected' }, { id: 'ok', label: 'Dup' }], DEFAULT_CALL_OUTCOMES)
    expect(list).toEqual([{ id: 'rnr', label: 'RNR', active: false }, { id: 'ok', label: 'Connected', active: true }])
  })
  it('both call forms read the admin list, active only', () => {
    expect(recordPage).toMatch(/callOutcomes\.filter\(item => item\.active\)/)
    expect(read('./crm/RecordWorkspace.tsx')).toMatch(/useCrmSettings\(\)\.callOutcomes\.filter\(item => item\.active\)/)
  })
})

describe('A5 Log call save', () => {
  const body = between(recordPage, "onClick={() => { const entry = quickCallEntry(outcome, callNote);", ' }}>{callSave.error').replace(/^\s*void /, 'return ')
  const run = (state: { logOk?: boolean; patchFails?: number; nextDay: string }) => {
    const calls = { log: 0, patch: [] as Row[], closed: false }
    let patchFails = state.patchFails ?? 0
    const loggedRef = { current: false }
    const ctl = { log: async () => { calls.log++; return state.logOk ?? true } }
    const patch = async (changes: Row) => { if (patchFails-- > 0) throw new Error('offline'); calls.patch.push(changes) }
    const callSave = { submit: async (work: () => Promise<void>) => { try { await work(); return true } catch { return false } } }
    const save = () => fn(['quickCallEntry', 'outcome', 'callNote', 'callSave', 'ctl', 'nextDay', 'patch', 'setLogging', 'loggedRef'], `const entry = quickCallEntry(outcome, callNote);${body}`)(
      (outcome: string, note: string) => ({ body: `${outcome} ${note}`, meta: {} }), 'Connected', '', callSave, ctl, state.nextDay, patch, (v: boolean) => { calls.closed = !v }, loggedRef) as Promise<void>
    return { calls, save }
  }
  it('one save logs the call and writes the follow-up date', async () => {
    const { calls, save } = run({ nextDay: '2026-12-21' })
    await save()
    expect(calls).toEqual({ log: 1, patch: [{ followUpDate: '2026-12-21' }], closed: true })
  })
  it('no date picked: no follow-up write', async () => {
    const { calls, save } = run({ nextDay: '' })
    await save()
    expect(calls.patch).toEqual([])
  })
  it('a failed log keeps the sheet open and writes no date', async () => {
    const { calls, save } = run({ nextDay: '2026-12-21', logOk: false })
    await save()
    expect(calls).toMatchObject({ patch: [], closed: false })
  })
  // Bug (RecordPage.tsx:201): when the call logs but the follow-up write fails, Retry logs the call a second time.
  it('Retry after a failed follow-up write does not log the call twice', async () => {
    const { calls, save } = run({ nextDay: '2026-12-21', patchFails: 1 })
    await save()
    await save()
    expect(calls.log).toBe(1)
  })
})

// ---------------------------------------------------------------- A9 schedule fields
describe('A9 schedule validation lands under the right field', () => {
  const input = (over: Partial<ScheduleInput>): ScheduleInput => ({ kind: 'site_visit', leadId: 'L-1', leadName: 'Asha', project: 'regal', start: '2026-12-21T05:00:00.000Z', minutes: 60, exec: 'Ravi', notes: '', ...over })
  const fieldOf = (over: Partial<ScheduleInput>) => { const built = buildScheduledRow(input(over), NOW.getTime(), DEFAULT_SCHEDULING); return 'error' in built ? scheduleErrorField(built.error) : 'ok' }
  const { minMinutes, maxMinutes } = DEFAULT_SCHEDULING
  it.each([
    ['empty start', { start: '' }, 'start'], ['time cleared', { start: fromInput('2026-12-21T') }, 'start'], ['hour 25', { start: fromInput('2026-12-21T25:00') }, 'start'],
    ['no exec', { exec: '  ' }, 'exec'], ['no project', { project: '' }, 'project'], ['no lead', { leadName: '' }, ''],
    ['min-1', { minutes: minMinutes - 1 }, 'minutes'], ['max+1', { minutes: maxMinutes + 1 }, 'minutes'], ['30.5 min', { minutes: 30.5 }, 'minutes'], ['NaN min', { minutes: Number.NaN }, 'minutes'],
    ['min', { minutes: minMinutes }, 'ok'], ['max', { minutes: maxMinutes }, 'ok'],
  ] as const)('%s -> %s', (_name, over, field) => expect(fieldOf(over as Partial<ScheduleInput>)).toBe(field))
  it('unknown and differently-cased messages map to no field', () => {
    expect(scheduleErrorField('choose a date and time')).toBe('')
    expect(scheduleErrorField('Network error')).toBe('')
  })
  it('the button names the thing, Today/Tomorrow use the IST day, and a cleared time falls back to 10:00', () => {
    const modal = read('./crm/ScheduleModal.tsx')
    expect(modal).toContain("kind === 'site_visit' ? 'Schedule visit' : `Add ${kindLabel(kind, scheduling).toLowerCase()}`")
    expect(modal).toContain('followUpDay(0)')
    expect(modal).toContain('followUpDay(1)')
    expect(modal).toContain("start.slice(11, 16) || '10:00'")
    expect(modal).toMatch(/min=\{scheduling\.minMinutes\} max=\{scheduling\.maxMinutes\}/)
  })
})

// ---------------------------------------------------------------- A10 whenLabel
describe('A10 whenLabel', () => {
  it('IST, not UTC: 23:30 IST tonight is Today even though it is 18:00 UTC', () => expect(whenLabel('2026-12-20T18:00:00.000Z', NOW)).toBe('Today 23:30'))
  it('00:15 IST tomorrow is Tomorrow although it is still the 20th in UTC', () => expect(whenLabel('2026-12-20T18:45:00.000Z', NOW)).toBe('Tomorrow 00:15'))
  it('at 23:59 IST, a visit at 00:30 IST is Tomorrow', () => expect(whenLabel('2026-12-21T00:30:00+05:30', IST('2026-12-20T23:59:00'))).toBe('Tomorrow 00:30'))
  it('year rollover: 31 Dec -> 1 Jan is Tomorrow; 2 Jan carries the weekday', () => {
    const late = IST('2026-12-31T22:00:00')
    expect(whenLabel('2027-01-01T10:00:00+05:30', late)).toBe('Tomorrow 10:00')
    expect(whenLabel('2027-01-02T10:00:00+05:30', late)).toBe('Sat 2 Jan, 10:00')
  })
  it('yesterday is not labelled Today', () => expect(whenLabel('2026-12-19T11:00:00+05:30', NOW)).toBe('Sat 19 Dec, 11:00'))
  it.each([[null], [123], [{}], ['  '], ['2026-13-45'], ['not a date']])('%j gives an empty label', value => expect(whenLabel(value, NOW)).toBe(''))
  // Known limit, not marked a bug: a real time of 05:30 IST is exactly midnight UTC and is shown as date-only.
  it('05:30 IST is read as date-only (documented limit)', () => expect(whenLabel('2026-12-20T05:30:00+05:30', NOW)).toBe('Today'))
  it('lead cards say "Overdue" in words, not colour alone', () => expect(app).toMatch(/className="rc-over">\{c\.label\} \{show\(c, r\)\} · Overdue/))
})

// ---------------------------------------------------------------- A7 new-record form
describe('A7 NewModal field errors', () => {
  const modal = between(app, 'function NewModal(', '\nfunction Dashboard(')
  const validateSrc = between(app, 'function validate(', '\nconst INPUT_TYPES')
  it('focus goes to the first invalid field in form order, located by data-field', () => {
    expect(modal).toContain('const firstBad = fields.find(f => problems[f.key])')
    expect(modal).toContain('[data-field="${firstBad.key}"] :is(input,select,textarea)')
    expect(modal).toMatch(/className="in" data-field=\{f\.key\}/)
  })
  it('each field error carries the id that aria-describedby points to', () => {
    expect(modal).toContain("'aria-describedby': errors[key] ? `err-${key}` : undefined")
    expect(modal).toContain('<em className="err" id={`err-${f.key}`}>{errors[f.key]}</em>')
  })
  it('required comes from the form rules and shows the word "required"', () => {
    expect(modal).toMatch(/'aria-required': requiredKeys\.has\(key\) \|\| undefined/)
    expect(modal).toMatch(/requiredKeys\.has\(f\.key\) && <> <i className="req">required<\/i>/)
  })
  it('Create reads Saving… and a second tap is ignored while saving', () => {
    expect(modal).toContain('if (saving) return')
    expect(modal).toContain('<Button variant="primary" busy={saving} onClick={save}>Create</Button>') // DS-A4: Button busy shows "Saving…" and disables
  })
  // Bug (App.tsx:732): requiredKeys keeps only messages ending in "required", so always-required Deal value, Payment
  // amount and Visit lead never get aria-required or the "required" marker.
  it('always-required fields (deal value, payment amount, visit lead) are marked required', () => {
    const messages = Object.fromEntries([...validateSrc.matchAll(/bad\('(\w+)', '([^']+)'\)/g)].map(match => [match[1], match[2]]))
    for (const key of ['value', 'amount', 'lead']) expect(messages[key], key).toMatch(/required$/)
  })
  // Bug (App.tsx:768-769): with a live phone problem the shown message has no id, yet aria-describedby="err-phone".
  it('the live phone message is the element aria-describedby="err-phone" points to', () => {
    expect(modal).toMatch(/<em className="err" id=\{`err-\$\{f\.key\}`\}>\{phoneProblem\(|<em className="err" id="err-phone">\{phoneProblem\(/)
  })
  // Bug (App.tsx:766): the visit Lead picker gets no control() props, so "Pick a lead" is not linked to its input.
  it('the Lead picker input is linked to its error with aria-describedby', () => {
    const picker = between(app, 'function LeadPicker(', '\nfunction NewModal(')
    expect(picker).toMatch(/aria-describedby/)
  })
  // Bug (crm/customFieldInputs.tsx:63): admin custom fields mark required with " *" and set no aria-required/aria-describedby.
  it('custom fields mark required with aria-required and link their errors', () => {
    const custom = read('./crm/customFieldInputs.tsx')
    expect(custom).toMatch(/aria-required/)
    expect(custom).toMatch(/aria-describedby/)
  })
})

// ---------------------------------------------------------------- A3 toast role
describe('A3 isErrorToast', () => {
  it.each(['Could not save', "Couldn't copy", '  failed to upload', 'ERROR: quota', 'Unable to reach Meta', 'No access to this lead', 'Not saved: offline', "Can't schedule"])('%j -> alert', message => expect(isErrorToast(message)).toBe(true))
  it.each(['Saved', 'Payment undone', 'Recorded ₹4,29,32,480 for Asha Rao', 'Re-queued: it will be sent shortly', 'Nothing to change', 'No visit scheduled yet', ''])('%j -> status', message => expect(isErrorToast(message)).toBe(false))
  it('"Errors fixed" style success text starting with an error word is announced as alert (heuristic limit)', () => expect(isErrorToast('Error-free import: 20 leads')).toBe(true))
  // Bug (auth/SyncNotice.tsx:14): failures that do not start with a failure word are announced politely.
  it.each([
    'Stage saved, but the timeline entry failed: offline',
    'This villa was just booked by someone else',
    'This day is locked by an approved payroll',
    'Files must be 10 MB or smaller',
  ])('%j -> alert', message => expect(isErrorToast(message)).toBe(true))
})

// ---------------------------------------------------------------- A2 contrast and focus
const hex = (value: string) => value.length === 4 ? '#' + [...value.slice(1)].map(c => c + c).join('') : value
const rgb = (value: string) => [1, 3, 5].map(i => parseInt(hex(value).slice(i, i + 2), 16))
const toHex = (channels: number[]) => '#' + channels.map(c => Math.round(c).toString(16).padStart(2, '0')).join('')
const mix = (a: string, percent: number, b: string) => toHex(rgb(a).map((c, i) => c * percent / 100 + rgb(b)[i] * (1 - percent / 100)))
const lum = (value: string) => { const [r, g, b] = rgb(value).map(c => c / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b }
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const tokensCss = read('./styles/tokens.css')
const line = (start: string) => tokensCss.split('\n').find(text => text.startsWith(start)) ?? ''
const token = (text: string, name: string) => hex((text.match(new RegExp(`--${name}:(#[0-9a-fA-F]{3,6})\\b`)) ?? [])[1] ?? '')
const light = line(':root{')
const dark = line('[data-mode=dark]{')
const surfaces = (text: string) => ['surface', 'side', 'canvas'].map(name => token(text, name))
const primary = token(light, 'primary')
const accent = token(light, 'accent')
const focusColour = { light: primary, dark: mix(primary, 30, '#ffffff') }

describe('A2 thresholds in both modes', () => {
  it('tokens parse (guards the rest of this block)', () => {
    for (const value of [primary, accent, ...surfaces(light), ...surfaces(dark), token(light, 'mut'), token(dark, 'mut')]) expect(value).toMatch(/^#[0-9a-f]{6}$/i)
  })
  for (const [mode, text] of [['light', light], ['dark', dark]] as const) {
    it(`--mut is at least 4.5:1 on every surface in ${mode}, with headroom reported`, () => {
      for (const surface of surfaces(text)) expect(ratio(token(text, 'mut'), surface)).toBeGreaterThanOrEqual(4.5)
    })
    it(`the focus ring colour is at least 3:1 on every surface in ${mode}`, () => {
      for (const surface of surfaces(text)) expect(ratio(focusColour[mode], surface)).toBeGreaterThanOrEqual(3)
    })
  }
  it('the ratio helper itself: black on white is 21, a colour on itself is 1', () => {
    expect(ratio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(ratio('#6b6b68', '#6b6b68')).toBe(1)
  })
  it('--focus resolves to --primary-tx in both modes', () => {
    expect(tokensCss).toMatch(/:root,\[data-mode\]\{--focus:var\(--primary-tx\)/)
    expect(tokensCss).toMatch(/:root,\[data-mode\]\{[^}]*--primary-tx:var\(--primary\)/)
    expect(dark).toContain('--primary-tx:color-mix(in srgb,var(--primary) 30%,#fff)')
  })
  it('brand navy and gold unchanged', () => { expect(primary.toLowerCase()).toBe('#181545'); expect(accent.toLowerCase()).toBe('#c39647') })
  it('search and select wrappers show focus-within; reduced motion turns off transitions and board snap', () => {
    expect(css).toContain('.search:focus-within,.sel:focus-within{outline:2px solid var(--focus)')
    expect(css).toMatch(/prefers-reduced-motion:reduce\)\{[^@]*transition-duration:\.01ms!important[^@]*\.board\{scroll-snap-type:none!important\}/)
  })
  // Bug (styles.css:48 and :100): `.in input:focus` (0,2,1) outranks `:focus-visible` (0,1,0) and paints the pale --ring
  // (gold 45% on surface), about 1.6:1, on every form input, select and textarea.
  it('form inputs inside .in get a focus ring of at least 3:1 in light mode', () => {
    const ringRule = css.match(/\.in input:focus,\.in select:focus\{outline:2px solid var\(--(\w+(?:-\w+)*)\)\}/)
    const used = ringRule?.[1] === 'ring' ? mix(accent, 45, token(light, 'surface')) : focusColour.light
    expect(ratio(used, token(light, 'surface'))).toBeGreaterThanOrEqual(3)
  })
})

// ---------------------------------------------------------------- A8 EmptyState
describe('A8 EmptyState', () => {
  it('with an action renders one 44px-class primary button and a status role', () => {
    const out = renderToStaticMarkup(createElement(EmptyState, { message: 'No lead yet.', action: { label: 'New lead', onClick: () => {} } }))
    expect(out).toBe('<div class="empty" role="status"><p>No lead yet.</p><button type="button" class="btn pri empty-action">New lead</button></div>')
  })
  it('without an action (role may not create) renders no button', () => {
    expect(renderToStaticMarkup(createElement(EmptyState, { message: 'No lead yet.' }))).not.toContain('<button')
  })
  it('message text is escaped', () => expect(renderToStaticMarkup(createElement(EmptyState, { message: '<b>x</b>' }))).toContain('&lt;b&gt;x&lt;/b&gt;'))
  const block = between(app, 'const emptyState = ', '\n  const Icon')
  it('no data offers New only when editable; filtered offers Clear filters to every role', () => {
    expect(block).toMatch(/action=\{editable \? \{ label: `New \$\{cfg\.singular\.toLowerCase\(\)\}`/)
    expect(block).toMatch(/rows\.length > 0 \|\| filtering\s*\n?\s*\? <EmptyState message=\{`No \$\{cfg\.singular\.toLowerCase\(\)\} matches these filters\.`\} action=\{\{ label: 'Clear filters'/)
  })
  it('Clear filters resets search, status, view and custom filters', () => expect(block).toContain("setQ(''); setStatus(''); setView(''); setCustomFilter({})"))
  it('Not found and unknown page each have their own text and a way back', () => {
    expect(app).toContain('<EmptyState message="This page does not exist." action={{ label: `Back to ${homeLabel}`')
    expect(app).toContain('<EmptyState message="This record was not found. It may have been removed." action={{ label: `Back to ${recordConfig.plural}`')
  })
})

// ---------------------------------------------------------------- A11 deals view preference
describe('A11 deals view remembered per user', () => {
  const init = between(app, "useState<'table' | 'board'>(", '\n').replace(/\)$/, '')
  const setter = between(app, "const setMode = (next: 'table' | 'board') => ", '\n')
  const initial = (id: string, phone: boolean, storage: unknown) => fn(['cfg', 'localStorage', 'modeKey', 'phone'], `return (${init})()`)({ id }, storage, 'sterlitee.deals-mode.a@b.c', phone)
  const store = (value: string | null) => ({ getItem: () => value, setItem: () => {} })
  it.each([['board', true, 'board'], ['table', false, 'table']] as const)('saved %s wins (phone=%s)', (saved, phone, expected) => expect(initial('deals', phone, store(saved))).toBe(expected))
  it.each([[null], [''], ['Board'], ['kanban'], ['"board"'], ['undefined']])('corrupt or missing %j falls back: phone list, desktop board', saved => {
    expect(initial('deals', true, store(saved))).toBe('table')
    expect(initial('deals', false, store(saved))).toBe('board')
  })
  it('other modules ignore the stored deals choice', () => expect(initial('leads', false, store('board'))).toBe('table'))
  it('no localStorage at all falls back', () => expect(initial('deals', true, undefined)).toBe('table'))
  // Bug (App.tsx:437): the read is not guarded like the write, so storage that throws (blocked cookies) crashes Deals.
  it('storage that throws on read falls back instead of crashing', () => {
    expect(initial('deals', true, { getItem: () => { throw new Error('SecurityError') }, setItem: () => {} })).toBe('table')
  })
  it('a write that throws (private mode) is swallowed and the view still changes', () => {
    let state = ''
    const run = fn(['setModeState', 'localStorage', 'modeKey', 'next'], setter.replace(/^\{/, '').replace(/\}$/, ''))
    expect(() => run((v: string) => { state = v }, { setItem: () => { throw new Error('quota') } }, 'k', 'board')).not.toThrow()
    expect(state).toBe('board')
  })
  it('the key is per user email', () => expect(app).toContain('const modeKey = `sterlitee.deals-mode.${email}`'))
})

// ---------------------------------------------------------------- A13 tablet rail, A1 leftovers
describe('A13 tablet rail', () => {
  const rail = between(css, '@media(min-width:601px) and (max-width:1100px){', '\n}')
  it('56px rail between 601 and 1100px; desktop rule hides the toggle', () => {
    expect(rail).toContain('.side{width:56px')
    expect(css).toContain('.rail-toggle,.rail-bd{display:none}')
  })
  it('every nav link keeps an accessible name and tooltip, current page is marked', () => {
    expect(app).toContain("title={n.label} aria-label={n.label} aria-current={pageBase === n.id ? 'page' : undefined}")
  })
  it('the toggle is labelled and reports expanded; navigating closes the rail', () => {
    expect(app).toContain("aria-label={railOpen ? 'Collapse menu' : 'Expand menu'} aria-expanded={railOpen}")
    expect(app).toMatch(/useEffect\(\(\) => \{ setNavOpen\(false\); setWsOpen\(false\); setRailOpen\(false\) \}, \[hash\]\)/)
  })
})

describe('A1 rules in Package A files', () => {
  const unlabelled = (source: string) => (source.match(/<button[^>]*className="ico[^"]*"[^>]*>/g) ?? []).filter(tag => !tag.includes('aria-label'))
  it('ScheduleModal, RecordPaymentDialog and ui.tsx have no unlabelled icon buttons', () => {
    for (const path of ['./crm/ScheduleModal.tsx', './crm/RecordPaymentDialog.tsx', './ui.tsx']) expect(unlabelled(read(path)), path).toEqual([])
  })
  // Bug (App.tsx:361 Theme, :592 bulk-confirm close): .ico buttons without aria-label.
  it('App.tsx has no unlabelled icon buttons', () => expect(unlabelled(app)).toEqual([]))
  // Bug (App.tsx:588 x2, :628): native confirm() is still used for archive/delete in App.tsx.
  it('App.tsx has no native confirm()', () => expect(app).not.toMatch(/[^.\w]confirm\(/))
})
