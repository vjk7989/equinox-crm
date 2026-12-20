import { createElement as h } from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// U9 edges. No jsdom: the react mock lets a test seed the dialog's useState slots and records setter calls,
// and the Button mock keeps the real button while capturing its onClick so submit() can be driven directly.
const hooks = vi.hoisted(() => ({
  seed: null as null | ((init: unknown, index: number) => unknown),
  index: 0,
  sets: [] as { index: number; value: unknown }[],
  buttons: [] as Record<string, any>[],
  call: null as null | ((name: string, data: unknown) => Promise<unknown>),
  calls: [] as { name: string; data: unknown }[],
}))
vi.mock('react', async importOriginal => {
  const real = await importOriginal<typeof import('react')>()
  return {
    ...real,
    default: real,
    useState: (init: unknown) => {
      const index = hooks.index++
      const [value] = real.useState(hooks.seed ? hooks.seed(init, index) : init)
      return [value, (next: unknown) => { hooks.sets.push({ index, value: next }) }]
    },
  }
})
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => (data: unknown) => { hooks.calls.push({ name, data }); return hooks.call ? hooks.call(name, data) : Promise.resolve({ data: { number: 'RCT/26/0001' } }) },
}))
vi.mock('../firebase', () => ({ functions: {} }))
vi.mock('../ui/Dialog', () => ({
  Dialog: ({ title, footer, children }: { title: string; footer: (close: () => void) => unknown; children: unknown }) => h('div', { 'data-title': title }, children as never, footer(() => undefined) as never),
}))
vi.mock('../ui/Button', async importOriginal => {
  const real = await importOriginal<typeof import('../ui/Button')>()
  return { ...real, Button: (props: Record<string, any>) => { hooks.buttons.push(props); return real.Button(props as never) } }
})

const { balanceOf, paymentProblem, receiptRequest, submitReceipt, TDS_MODE, MAX_REFERENCE } = await import('./paymentRecord')
const { RecordPaymentDialog } = await import('./RecordPaymentDialog')
const { DEFAULT_LISTS } = await import('../../functions/src/crm/listsLib')

const now = new Date('2026-12-20T10:00:00+05:30')
const row = { id: 'P1', customer: 'Asha', booking: 'BK-1', milestone: 'On booking', amount: 1000, paid: 0, status: 'Due', due: '2027-01-10T00:00:00.000Z', mode: 'UPI', bookingId: 'B1' }
const input = { amount: 400, mode: 'UPI', reference: 'UTR1', date: '2026-12-19' }
// Dialog useState order: amount, mode, reference, date, review, error, busy.
const SLOT = { amount: 0, mode: 1, reference: 2, date: 3, review: 4, error: 5, busy: 6 } as const
const modes = DEFAULT_LISTS.paymentModes

beforeEach(() => { hooks.seed = null; hooks.index = 0; hooks.sets = []; hooks.buttons = []; hooks.call = null; hooks.calls = [] })

const render = (props: Partial<Parameters<typeof RecordPaymentDialog>[0]> = {}, slots: Partial<Record<keyof typeof SLOT, unknown>> = {}) => {
  hooks.index = 0
  hooks.buttons = []
  hooks.seed = (init, index) => { const entry = Object.entries(SLOT).find(([, slot]) => slot === index); return entry && entry[0] in slots ? slots[entry[0] as keyof typeof SLOT] : init }
  const onRecorded = vi.fn()
  const html = renderToStaticMarkup(h(RecordPaymentDialog, { row, modes, onRecorded, onClose: () => undefined, ...props }))
  return { html, onRecorded }
}
const button = (label: RegExp) => hooks.buttons.find(props => label.test(String(Array.isArray(props.children) ? props.children.join('') : props.children)))
const flush = () => new Promise(resolve => setTimeout(resolve, 0))

describe('U9 paymentProblem: amount', () => {
  it('zero, negative, blank (Number("") is 0), NaN and Infinity are refused', () => {
    for (const amount of [0, -1, -0.01, Number(''), Number.NaN, Number.POSITIVE_INFINITY]) expect(paymentProblem(row, { ...input, amount }, now), String(amount)).toMatch(/amount/i)
  })
  it('the smallest valid amount (0.01) is accepted; 0.009 is refused', () => {
    expect(paymentProblem(row, { ...input, amount: 0.01 }, now)).toBe('')
    expect(paymentProblem(row, { ...input, amount: 0.009 }, now)).toMatch(/amount/i)
  })
  it('more than two decimals is refused; exactly two (including float noise like 0.29) is accepted', () => {
    expect(paymentProblem(row, { ...input, amount: 10.001 }, now)).toMatch(/two decimals/)
    expect(paymentProblem(row, { ...input, amount: 10.125 }, now)).toMatch(/two decimals/)
    expect(paymentProblem(row, { ...input, amount: 10.12 }, now)).toBe('')
    expect(paymentProblem(row, { ...input, amount: 0.29 }, now)).toBe('')
  })
  it('the full balance is accepted and one paisa more is refused, also with an earlier part payment', () => {
    expect(paymentProblem(row, { ...input, amount: 1000 }, now)).toBe('')
    expect(paymentProblem(row, { ...input, amount: 1000.01 }, now)).toMatch(/balance/)
    expect(paymentProblem({ ...row, paid: 999.99 }, { ...input, amount: 0.01 }, now)).toBe('')
    expect(paymentProblem({ ...row, paid: 999.99 }, { ...input, amount: 0.02 }, now)).toMatch(/balance/)
  })
  it('a fully paid row takes nothing', () => expect(paymentProblem({ ...row, paid: 1000 }, { ...input, amount: 0.01 }, now)).toMatch(/balance/))
})

describe('U9 paymentProblem: TDS, booking and reference', () => {
  it('TDS (26QB) with a blank or whitespace-only challan is refused', () => {
    for (const reference of ['', ' ', '\t', '\n  \t']) expect(paymentProblem(row, { ...input, mode: TDS_MODE, reference }, now), JSON.stringify(reference)).toMatch(/challan/)
  })
  it('the TDS mode id is exactly the admin list id (so the check fires for the default list)', () => {
    expect(modes.some(item => item.id === TDS_MODE && item.active)).toBe(true)
  })
  it('a non-TDS mode may leave the reference blank', () => expect(paymentProblem(row, { ...input, reference: '   ' }, now)).toBe(''))
  it('a row with bookingId missing, undefined, null or empty is refused', () => {
    const { bookingId: _omit, ...noBooking } = row
    for (const target of [noBooking, { ...row, bookingId: undefined }, { ...row, bookingId: null }, { ...row, bookingId: '' }]) {
      expect(paymentProblem(target, input, now)).toMatch(/not linked to a booking/)
    }
  })
  // BUG (low): paymentRecord.ts:21 tests String(row.bookingId ?? '') for truthiness, so a whitespace-only id passes the client and
  // receiptRequest sends it. Fix: if (!String(row.bookingId ?? '').trim()) return 'This milestone is not linked ...'.
  it('a whitespace-only bookingId is refused like an empty one', () => {
    expect(paymentProblem({ ...row, bookingId: '   ' }, input, now)).toMatch(/not linked to a booking/)
  })
  it('a reference of exactly the limit is accepted after trimming; one more is refused', () => {
    expect(paymentProblem(row, { ...input, reference: ` ${'x'.repeat(MAX_REFERENCE)} ` }, now)).toBe('')
    expect(paymentProblem(row, { ...input, reference: 'x'.repeat(MAX_REFERENCE + 1) }, now)).toMatch(/at most/)
  })
  it('impossible calendar dates are refused', () => {
    for (const date of ['2026-02-30', '2026-13-01', '19-12-2026', '2026-12-19T00:00']) expect(paymentProblem(row, { ...input, date }, now), date).toMatch(/date/i)
  })
  it('balanceOf treats junk amount or paid as 0 and rounds to paise', () => {
    expect(balanceOf({ amount: 'x', paid: 'y' })).toBe(0)
    expect(balanceOf({ amount: 1000.1, paid: 0.2 })).toBe(999.9)
  })
})

describe('U9 server call', () => {
  it('the request carries only booking, amount, mode, reference and date: no paid, status or paidOn', () => {
    const request = receiptRequest(row, { ...input, reference: '  R  ' })
    expect(Object.keys(request).sort()).toEqual(['amount', 'bookingId', 'mode', 'receivedOn', 'reference'])
    expect(request.reference).toBe('R')
  })
  it('a server refusal reaches the caller unchanged', async () => {
    const refusal = Object.assign(new Error('The date cannot be in the future'), { code: 'functions/invalid-argument' })
    hooks.call = () => Promise.reject(refusal)
    await expect(submitReceipt(row, input)).rejects.toBe(refusal)
    expect(hooks.calls).toEqual([{ name: 'recordReceipt', data: receiptRequest(row, input) }])
  })
  it('a reply with no number gives an empty receipt number, not "undefined"', async () => {
    hooks.call = () => Promise.resolve({ data: null })
    await expect(submitReceipt(row, input)).resolves.toEqual({ number: '' })
  })
  it('the client writes none of paid, status, paidOn, mode or reference to crm_payments', () => {
    const source = ['./paymentRecord.ts', './RecordPaymentDialog.tsx'].map(path => readFileSync(new URL(path, import.meta.url), 'utf8')).join('\n')
    expect(source).not.toMatch(/setDoc|updateDoc|addDoc|writeBatch|runTransaction/)
    expect(source).not.toMatch(/paymentChanges|paymentUndo/)
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8')
    expect(app).not.toMatch(/paymentChanges|paymentUndo/)
    expect(app).toMatch(/<RecordPaymentDialog row=\{row\} modes=\{lists\.paymentModes\}/)
  })
})

describe('U9 dialog', () => {
  const hidden = [...modes.map(item => item.id === 'Cash' ? { ...item, active: false } : item), { id: 'Crypto', label: 'Crypto', active: false }]
  it('offers only the active admin payment modes', () => {
    const { html } = render({ modes: hidden })
    for (const item of hidden.filter(item => item.active)) expect(html).toContain(`<option value="${item.id}"`)
    expect(html).not.toContain('value="Cash"')
    expect(html).not.toContain('value="Crypto"')
  })
  it("a row whose saved mode is hidden does not preselect it; the first active mode is used", () => {
    hooks.index = 0
    let seenMode: unknown
    hooks.seed = (init, index) => { if (index === SLOT.mode) seenMode = init; return init }
    renderToStaticMarkup(h(RecordPaymentDialog, { row: { ...row, mode: 'Cash' }, modes: hidden, onRecorded: () => undefined, onClose: () => undefined }))
    expect(seenMode).toBe('NEFT')
  })
  it('with every mode hidden the mode is blank and Review is refused', () => {
    hooks.index = 0
    let seenMode: unknown
    hooks.seed = (init, index) => { if (index === SLOT.mode) seenMode = init; return init }
    renderToStaticMarkup(h(RecordPaymentDialog, { row, modes: modes.map(item => ({ ...item, active: false })), onRecorded: () => undefined, onClose: () => undefined }))
    expect(seenMode).toBe('')
    expect(paymentProblem(row, { ...input, mode: '' }, now)).toMatch(/mode/)
  })
  it('the TDS hint appears only for the TDS mode', () => {
    expect(render({}, { mode: TDS_MODE }).html).toContain('challan number')
    expect(render({}, { mode: 'UPI' }).html).not.toContain('challan number')
  })
  it('Review with an invalid entry stays on the form and sets the error', () => {
    render({}, { amount: '0' })
    button(/^Review$/)!.onClick()
    expect(hooks.sets).toContainEqual({ index: SLOT.error, value: 'Enter the amount received' })
    expect(hooks.sets.some(set => set.index === SLOT.review && set.value === true)).toBe(false)
  })
  it('Review on a row with no bookingId is refused before any call', () => {
    render({ row: { ...row, bookingId: '' } })
    button(/^Review$/)!.onClick()
    expect(hooks.sets.find(set => set.index === SLOT.error)?.value).toMatch(/booking/)
    expect(hooks.calls).toEqual([])
  })
  it('confirming calls recordReceipt once with the trimmed reference and passes the number up', async () => {
    const { onRecorded } = render({}, { review: true, amount: '400', reference: '  UTR7 ', mode: 'UPI', date: '2026-12-19' })
    button(/^Record /)!.onClick()
    await flush()
    expect(hooks.calls).toEqual([{ name: 'recordReceipt', data: { bookingId: 'B1', amount: 400, mode: 'UPI', reference: 'UTR7', receivedOn: '2026-12-19' } }])
    expect(onRecorded).toHaveBeenCalledWith({ amount: 400, mode: 'UPI', reference: 'UTR7', date: '2026-12-19' }, 'RCT/26/0001')
    expect(hooks.sets).toContainEqual({ index: SLOT.busy, value: true })
  })
  it('a server refusal shows its message, clears busy, and does not close or report success', async () => {
    hooks.call = () => Promise.reject(new Error('The date cannot be in the future'))
    const { onRecorded } = render({}, { review: true })
    button(/^Record /)!.onClick()
    await flush()
    expect(onRecorded).not.toHaveBeenCalled()
    expect(hooks.sets).toContainEqual({ index: SLOT.error, value: 'The date cannot be in the future' })
    expect(hooks.sets.filter(set => set.index === SLOT.busy).map(set => set.value)).toEqual([true, false])
    expect(hooks.sets.some(set => set.index === SLOT.review && set.value === false)).toBe(false)
  })
  it('a refusal with no message falls back to a generic one', async () => {
    hooks.call = () => Promise.reject({ code: 'internal' })
    render({}, { review: true })
    button(/^Record /)!.onClick()
    await flush()
    expect(hooks.sets).toContainEqual({ index: SLOT.error, value: 'The receipt could not be recorded. Try again.' })
  })
  it('the error banner renders on the review step and the dialog stays on review', () => {
    const { html } = render({}, { review: true, error: 'Booking is archived' })
    expect(html).toContain('data-title="Review payment"')
    expect(html).toContain('Booking is archived')
  })
  it('while busy, Record and Back are disabled so a second click cannot submit again', () => {
    const { html } = render({}, { review: true, busy: true })
    expect(button(/^Record /)!.busy).toBe(true)
    expect(button(/^Back$/)!.disabled).toBe(true)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>.*Recording…/)
    expect((html.match(/<button[^>]*disabled=""/g) ?? []).length).toBe(2)
  })
  it('the review shows the amount with inrExact and the date in IST', () => {
    const { html } = render({}, { review: true, amount: '1000.5', date: '2026-12-19' })
    expect(html).toContain('₹1,000.50')
    expect(html).toContain('19 Dec 2026')
  })
})
