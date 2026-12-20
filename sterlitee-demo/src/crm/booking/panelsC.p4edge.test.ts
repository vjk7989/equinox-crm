import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Phase 4 U4 + U6 edge cases. No DOM renderer: in 'direct' mode useState reads a state table and the
// component is called as a plain function so handlers can be invoked; in 'seed' mode that table is fed
// to a real renderToStaticMarkup pass for the top component only.
const hk = vi.hoisted(() => ({ mode: 'real' as 'real' | 'direct' | 'seed', table: [] as unknown[], index: 0, queue: [] as unknown[] }))
vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>()
  const useState = (initial: unknown) => {
    if (hk.mode === 'direct') {
      const slot = hk.index++
      if (!(slot in hk.table)) hk.table[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      return [hk.table[slot], (next: unknown) => { hk.table[slot] = typeof next === 'function' ? (next as (value: unknown) => unknown)(hk.table[slot]) : next }]
    }
    if (hk.mode === 'seed' && hk.queue.length) return actual.useState(hk.queue.shift())
    return actual.useState(initial as never)
  }
  return { ...actual, default: { ...actual, useState }, useState }
})
const fn = vi.hoisted(() => ({ calls: [] as { name: string; data: Record<string, unknown> }[], reply: (() => ({})) as (name: string, data: Record<string, unknown>) => unknown }))
vi.mock('firebase/functions', () => ({
  getFunctions: () => ({}),
  httpsCallable: (_functions: unknown, name: string) => async (data: Record<string, unknown>) => {
    fn.calls.push({ name, data })
    return { data: await fn.reply(name, data) }
  },
}))
vi.mock('../../firebase', () => ({ db: {}, functions: {}, auth: {}, storage: {}, app: {} }))

const { DEFAULT_CRM_SETTINGS } = await import('../crmSettings')
const { CustomerKycPanel } = await import('./CustomerKycPanel')
const { CollectionsView, totalsOf } = await import('./CollectionsPanel')
const { ReceiptDialog, receiptProblems } = await import('./ReceiptDialog')
const { previewAllocation, uploadKyc, mayDo, TDS_MODE } = await import('../receivablesClient')
const { Button } = await import('../../ui/Button')
const { Dialog } = await import('../../ui/Dialog')
const { DataList } = await import('../../ui/DataList')
const { Select } = await import('../../ui/Select')
const { Field } = await import('../../ui/Field')
const { istDate } = await import('../../../functions/src/crm/moneyLib')

type El = { type: unknown; props: Record<string, any> }
const isEl = (node: unknown): node is El => !!node && typeof node === 'object' && 'props' in (node as object)
const walk = (node: unknown, out: El[] = []): El[] => {
  if (Array.isArray(node)) node.forEach(child => walk(child, out))
  else if (isEl(node)) {
    out.push(node)
    for (const value of Object.values(node.props)) if (Array.isArray(value) || isEl(value)) walk(value, out)
  }
  return out
}
const textOf = (node: unknown): string => (typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join('') : isEl(node) ? textOf(node.props.children) : '')
const buttons = (tree: unknown, label: string) => walk(tree).filter(item => item.type === Button && textOf(item.props.children).includes(label))
const dialogOf = (tree: unknown) => walk(tree).find(item => item.type === Dialog)
const footer = (tree: unknown) => dialogOf(tree)!.props.footer(() => undefined) as unknown

const direct = <TProps,>(component: (props: TProps) => unknown, props: TProps) => {
  hk.mode = 'direct'
  hk.index = 0
  try { return component(props) } finally { hk.mode = 'real' }
}
const seeded = <TProps extends object,>(component: (props: TProps) => unknown, props: TProps) => {
  hk.mode = 'seed'
  hk.queue = [...hk.table]
  try { return renderToStaticMarkup(h(component as never, props)) } finally { hk.mode = 'real'; hk.queue = [] }
}

const settings = DEFAULT_CRM_SETTINGS
const as = (id: string) => ({ id }) as never
const booking = { id: 'B-1' } as never
const customerOf = (applicants: object[], kyc: object = {}) => ({ id: 'c', applicants, kyc, data: {} }) as never
const kycProps = (role: string, customer: unknown) => ({ booking, customer, settings, role: as(role) }) as never
const html = (role: string, customer: unknown) => renderToStaticMarkup(h(CustomerKycPanel, kycProps(role, customer)))

beforeEach(() => {
  hk.table = []
  fn.calls = []
  fn.reply = () => ({})
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

// ---------------- U4 applicants ----------------
describe('U4 applicants', () => {
  const four = ['a1', 'a2', 'a3', 'a4'].map((applicantId, index) => ({ applicantId, name: `P${index}`, phone: '', email: '', pan: '', address: '', buyerType: '' }))

  it('Edit applicants copies every applicantId into the form and Save sends them back', async () => {
    const customer = customerOf([{ applicantId: 'a1', name: 'Asha', pan: 'ABCDE1234F' }, { applicantId: 'a2', name: 'Bala' }])
    const tree = direct(CustomerKycPanel, kycProps('admin', customer))
    buttons(tree, 'Edit applicants')[0].props.onClick()
    expect((hk.table[0] as { applicantId: string }[]).map(item => item.applicantId)).toEqual(['a1', 'a2'])
    const save = buttons(footer(direct(CustomerKycPanel, kycProps('admin', customer))), 'Save')[0]
    await save.props.onClick()
    expect(fn.calls).toHaveLength(1)
    expect(fn.calls[0].name).toBe('bookingUpdateApplicants')
    expect(fn.calls[0].data.bookingId).toBe('B-1')
    expect((fn.calls[0].data.applicants as { applicantId: string; name: string }[]).map(item => [item.applicantId, item.name])).toEqual([['a1', 'Asha'], ['a2', 'Bala']])
    expect(hk.table[0]).toBeNull()
  })

  it('with no applicants the form starts with one blank primary and the primary has no Remove', () => {
    const tree = direct(CustomerKycPanel, kycProps('admin', customerOf([])))
    buttons(tree, 'Edit applicants')[0].props.onClick()
    expect(hk.table[0]).toHaveLength(1)
    expect(buttons(direct(CustomerKycPanel, kycProps('admin', customerOf([]))), 'Remove')).toHaveLength(0)
    expect(html('admin', customerOf([]))).toContain('No applicants yet.')
  })

  it('removing a co-applicant keeps the applicantId of everyone who moves up a slot', () => {
    hk.table = [four.slice(0, 3)]
    const tree = direct(CustomerKycPanel, kycProps('admin', customerOf(four.slice(0, 3))))
    const removes = buttons(tree, 'Remove')
    expect(removes).toHaveLength(2)
    removes[0].props.onClick()
    expect((hk.table[0] as { applicantId: string }[]).map(item => item.applicantId)).toEqual(['a1', 'a3'])
  })

  // Fixed bug, kept as a regression: CustomerKycPanel.tsx:110 - "Add co-applicant" is always shown, so a 5th applicant can be added and is only
  // refused by the server ("Give 1 to 4 applicants"). Fix: render it only while editing.length < 4 (or disabled at 4).
  it('refuses a 5th applicant in the UI', () => {
    hk.table = [four]
    const tree = direct(CustomerKycPanel, kycProps('admin', customerOf(four)))
    const add = buttons(tree, 'Add co-applicant')[0]
    expect(!add || add.props.disabled === true).toBe(true)
  })

  it('3 applicants still offer Add co-applicant (the 4th is allowed)', () => {
    hk.table = [four.slice(0, 3)]
    const tree = direct(CustomerKycPanel, kycProps('admin', customerOf(four.slice(0, 3))))
    buttons(tree, 'Add co-applicant')[0].props.onClick()
    expect(hk.table[0]).toHaveLength(4)
  })

  it('a duplicate PAN refused by the server is shown inside the dialog and the dialog stays open', async () => {
    const dupes = [{ ...four[0], pan: 'ABCDE1234F' }, { ...four[1], pan: 'abcde1234f' }]
    hk.table = [dupes]
    fn.reply = () => { throw Object.assign(new Error('x'), { code: 'functions/invalid-argument', message: 'Two applicants share the same PAN or phone' }) }
    await buttons(footer(direct(CustomerKycPanel, kycProps('admin', customerOf(dupes)))), 'Save')[0].props.onClick()
    expect(hk.table[0]).toEqual(dupes)
    expect(seeded(CustomerKycPanel, kycProps('admin', customerOf(dupes)))).toContain('Two applicants share the same PAN or phone')
  })

  it('escapes HTML in applicant names, in the header and in the KYC banner', () => {
    const out = html('admin', customerOf([{ applicantId: 'x', name: '<img src=x onerror=alert(1)>', phone: '<b>9</b>' }]))
    expect(out).not.toContain('<img src=x')
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(out).not.toContain('<b>9</b>')
  })
})

// ---------------- U4 KYC ----------------
describe('U4 KYC banner, verify and waive', () => {
  const asha = (kyc: object = {}) => customerOf([{ applicantId: 'a', name: 'Asha', buyerType: 'Individual' }], kyc)

  it('warn-only banner lists each missing doc, with no blocking wording', () => {
    const out = html('admin', asha())
    expect(out).toContain('KYC is incomplete. Booking can still go ahead.')
    for (const label of ['PAN', 'Aadhaar', 'Address proof']) expect(out).toContain(`Asha: ${label}`)
    expect(out).not.toContain('Asha: Photo')
    expect(out).not.toContain('Asha: Passport')
  })

  it('banner disappears when every required doc is verified or waived with a reason', () => {
    const done = { 0: { PAN: { status: 'verified' }, Aadhaar: { status: 'waived', reason: 'Old buyer' }, 'Address proof': { status: 'verified' } } }
    expect(html('admin', asha(done))).not.toContain('KYC is incomplete')
  })

  it('a waived doc with a blank stored reason still counts as missing', () => {
    const half = { 0: { PAN: { status: 'verified' }, Aadhaar: { status: 'waived', reason: '   ' }, 'Address proof': { status: 'verified' } } }
    expect(html('admin', asha(half))).toContain('Asha: Aadhaar')
  })

  it('Verify shows only for an uploaded file, Waive only for docs not yet done', () => {
    const kyc = { 0: { PAN: { status: 'uploaded', path: 'p' }, Aadhaar: { status: 'verified', path: 'q' }, 'Address proof': { status: 'uploaded' } } }
    const tree = direct(CustomerKycPanel, kycProps('accounts', asha(kyc)))
    expect(buttons(tree, 'Verify')).toHaveLength(1)
    // PAN, Address proof, Passport, Photo, Company registration: everything but verified Aadhaar.
    expect(buttons(tree, 'Waive')).toHaveLength(settings.lists.kycDocs.filter(item => item.active).length - 1)
  })

  it('Verify sends the verify action for the right applicant slot and doc', async () => {
    const kyc = { 0: { PAN: { status: 'uploaded', path: 'p' } } }
    await buttons(direct(CustomerKycPanel, kycProps('accounts', asha(kyc))), 'Verify')[0].props.onClick()
    expect(fn.calls[0]).toEqual({ name: 'bookingSetKyc', data: { bookingId: 'B-1', applicant: 0, docId: 'PAN', action: 'verify' } })
  })

  const openWaive = () => {
    const tree = direct(CustomerKycPanel, kycProps('admin', asha()))
    buttons(tree, 'Waive')[0].props.onClick()
    const textarea = walk(dialogOf(direct(CustomerKycPanel, kycProps('admin', asha())))).find(item => item.type === 'textarea')!
    return (value: string) => textarea.props.onChange({ target: { value } })
  }
  const pressWaive = () => buttons(footer(direct(CustomerKycPanel, kycProps('admin', asha()))), 'Waive')[0].props.onClick()

  it.each([['blank', ''], ['whitespace only', '   \n ']])('waive with a %s reason is refused before any call', async (_name, reason) => {
    openWaive()(reason)
    await pressWaive()
    expect(fn.calls).toHaveLength(0)
    expect(hk.table[3]).toBe('A waiver needs a reason')
    expect(seeded(CustomerKycPanel, kycProps('admin', asha()))).toContain('A waiver needs a reason')
  })

  it('waive with a 301-character reason is refused before any call', async () => {
    openWaive()('x'.repeat(301))
    await pressWaive()
    expect(fn.calls).toHaveLength(0)
    expect(hk.table[3]).toBe('Waiver reason must be 300 characters or fewer')
  })

  it('waive with exactly 300 characters (plus padding) is sent trimmed and closes the dialog', async () => {
    openWaive()(`  ${'y'.repeat(300)}  `)
    await pressWaive()
    expect(fn.calls).toHaveLength(1)
    expect(fn.calls[0].data).toMatchObject({ bookingId: 'B-1', applicant: 0, docId: 'PAN', action: 'waive', reason: 'y'.repeat(300) })
    expect(hk.table[1]).toBeNull()
    expect(hk.table[2]).toBe('')
  })
})

describe('U4 KYC upload through a signed URL', () => {
  const fileOf = (name: string, type: string, size: number) => ({ name, type, size }) as File

  it('asks for a signed URL, then PUTs the file to it with its content type', async () => {
    fn.reply = () => ({ url: 'https://signed.example/upload' })
    const fetch = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('fetch', fetch)
    const result = await uploadKyc('B-1', 1, 'PAN', fileOf('pan.pdf', 'application/pdf', 1000))
    expect(result.ok).toBe(true)
    expect(fn.calls[0]).toEqual({ name: 'bookingSetKyc', data: { bookingId: 'B-1', applicant: 1, docId: 'PAN', action: 'upload', name: 'pan.pdf', type: 'application/pdf', size: 1000 } })
    expect(fetch).toHaveBeenCalledWith('https://signed.example/upload', expect.objectContaining({ method: 'PUT', headers: expect.objectContaining({ 'Content-Type': 'application/pdf' }) }))
  })

  it('a refused signed URL never uploads and reports Not permitted', async () => {
    fn.reply = () => { throw Object.assign(new Error('x'), { code: 'functions/permission-denied' }) }
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    expect(await uploadKyc('B-1', 0, 'PAN', fileOf('a.pdf', 'application/pdf', 10))).toEqual({ ok: false, error: 'Not permitted' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([['a network error', async () => { throw new Error('offline') }], ['a 403 from storage', async () => ({ ok: false })]])('%s gives the plain upload error', async (_name, impl) => {
    fn.reply = () => ({ url: 'https://signed.example/u' })
    vi.stubGlobal('fetch', vi.fn(impl))
    expect(await uploadKyc('B-1', 0, 'PAN', fileOf('a.pdf', 'application/pdf', 10))).toEqual({ ok: false, error: 'The upload failed. Try again.' })
  })

  it('exactly 10 MB of PDF is allowed through to the server', async () => {
    fn.reply = () => ({ url: 'https://signed.example/u' })
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })))
    expect((await uploadKyc('B-1', 0, 'PAN', fileOf('a.pdf', 'application/pdf', 10 * 1024 * 1024))).ok).toBe(true)
  })

  // Fixed bug, kept as a regression: receivablesClient.ts:46 - uploadKyc sends any type straight to bookingSetKyc; only the <input accept>
  // hint (CustomerKycPanel.tsx:86) filters, and drag/drop or "All files" bypasses it. Fix: before setKyc, refuse
  // types other than application/pdf, image/jpeg, image/png with { ok: false, error: 'Upload a PDF, JPG or PNG' }.
  it('refuses a wrong file type in the client before asking for a URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })))
    const result = await uploadKyc('B-1', 0, 'PAN', fileOf('run.exe', 'application/x-msdownload', 100))
    expect(fn.calls).toHaveLength(0)
    expect(result.ok).toBe(false)
  })

  // Fixed bug, kept as a regression: receivablesClient.ts:46 - no client size check. Fix: refuse file.size > 10 * 1024 * 1024 (and size 0)
  // with 'File must be 10 MB or smaller' before calling setKyc.
  it('refuses a file over 10 MB in the client before asking for a URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })))
    const result = await uploadKyc('B-1', 0, 'PAN', fileOf('big.pdf', 'application/pdf', 10 * 1024 * 1024 + 1))
    expect(fn.calls).toHaveLength(0)
    expect(result.ok).toBe(false)
  })

  // Fixed bug, kept as a regression: receivablesClient.ts:49 - a reply without url makes fetch('') PUT the file to the current page URL.
  // Fix: if (!signed.data.url) return { ok: false, error: 'The upload failed. Try again.' } before fetch.
  it('does not PUT anywhere when the signed reply has no url', async () => {
    fn.reply = () => ({})
    const fetch = vi.fn(async () => ({ ok: true }))
    vi.stubGlobal('fetch', fetch)
    const result = await uploadKyc('B-1', 0, 'PAN', fileOf('a.pdf', 'application/pdf', 10))
    expect(fetch).not.toHaveBeenCalled()
    expect(result.ok).toBe(false)
  })
})

describe('U4 buttons per role (default admin bookings roles)', () => {
  const asha = customerOf([{ applicantId: 'a', name: 'Asha', buyerType: 'Individual' }], { 0: { PAN: { status: 'uploaded', path: 'p' } } })
  it('accounts can edit, upload, verify and waive', () => {
    const out = html('accounts', asha)
    for (const label of ['Edit applicants', 'Upload file', '>Verify<', '>Waive<']) expect(out).toContain(label)
  })
  it('executive can edit and upload but not verify or waive', () => {
    const out = html('executive', asha)
    expect(out).toContain('Edit applicants')
    expect(out).toContain('Upload file')
    expect(out).not.toContain('>Verify<')
    expect(out).not.toContain('>Waive<')
  })
  it('gre-desk sees the panel read-only', () => {
    const out = html('gre-desk', asha)
    for (const label of ['Edit applicants', 'Upload file', '>Verify<', '>Waive<']) expect(out).not.toContain(label)
    expect(out).toContain('KYC is incomplete')
  })
  it('an admin-granted kycVerify role gets Verify', () => {
    const custom = { ...settings, bookings: { ...settings.bookings, roles: { ...settings.bookings.roles, kycVerify: ['manager'] } } }
    expect(renderToStaticMarkup(h(CustomerKycPanel, { booking, customer: asha, settings: custom, role: as('manager') } as never))).toContain('>Verify<')
  })
  // Fixed bug, kept as a regression: CustomerKycPanel.tsx:83 - Upload is gated by canEdit (confirm role), but bookingSetKyc upload needs the
  // kycVerify role or the owning executive (functions/src/bookings.ts:114). A manager sees "Upload file" and is
  // refused. Fix: gate the upload label on mayDo(role, 'kycVerify', ...) || role === 'executive'.
  it('manager (confirm but not kycVerify) is not offered an upload the server refuses', () => {
    expect(mayDo('manager', 'confirm', settings.bookings)).toBe(true)
    expect(html('manager', asha)).not.toContain('Upload file')
  })
  // Accepted: the panel does not know the owner, so any executive sees Upload; the server refuses a non-owner.
  it("an executive uploading on another executive's booking sees the server's refusal", async () => {
    fn.reply = () => { throw Object.assign(new Error('x'), { code: 'functions/permission-denied', message: 'Your role cannot do this' }) }
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    const props = { booking: { id: 'B-1', execEmail: 'other@sterlitee.com' }, customer: asha, settings, role: as('executive') } as never
    const input = walk(direct(CustomerKycPanel, props)).find(item => item.type === 'input' && item.props.type === 'file')!
    const target = { files: [{ name: 'pan.pdf', type: 'application/pdf', size: 100 }], value: 'C:\\fakepath\\pan.pdf' }
    await input.props.onChange({ target })
    expect(target.value).toBe('')
    expect(fn.calls[0].data).toMatchObject({ action: 'upload', applicant: 0 })
    expect(fetch).not.toHaveBeenCalled()
    expect(hk.table[3]).toBe('Not permitted')
    expect(seeded(CustomerKycPanel, props)).toContain('Not permitted')
  })
})

// ---------------- U6 collections ----------------
const collectionsProps = (role: string, payments: object[], receipts: object[]) => ({ booking, customer: null, settings, role: as(role), payments, receipts }) as never
const collections = (role: string, payments: object[], receipts: object[]) => renderToStaticMarkup(h(CollectionsView, collectionsProps(role, payments, receipts)))

describe('U6 collections tiles', () => {
  it('totals ignore archived rows and handle partial, paid and overpaid rows', () => {
    const rows = [
      { id: 'a', amount: 1000, paid: 0 }, { id: 'b', amount: 1000, paid: 400 }, { id: 'c', amount: 500, paid: 500 },
      { id: 'd', amount: 100, paid: 150 }, { id: 'e', amount: 9999, paid: 0, archived: true },
    ]
    expect(totalsOf(rows as never)).toEqual({ billed: 260000, received: 105000, balance: 160000 })
  })
  it('an empty schedule gives zero tiles, no bad tone, and the empty messages', () => {
    expect(totalsOf([])).toEqual({ billed: 0, received: 0, balance: 0 })
    const out = collections('admin', [], [])
    expect(out).toContain('No payment schedule yet.')
    expect(out).toContain('No receipts yet.')
    expect(out).not.toContain('stat-bad')
    expect(out.match(/₹0/g)?.length).toBe(3)
  })
  it('tiles use inr(paise / 100) in Indian grouping and flag an open balance', () => {
    const out = collections('admin', [{ id: 'p', amount: 1234567, paid: 34567, due: '2026-01-01' }], [])
    expect(out).toContain('₹12,34,567')
    expect(out).toContain('₹34,567')
    expect(out).toContain('₹12,00,000')
    expect(out).toContain('stat-bad')
  })
})

describe('U6 receipts list and cancellation', () => {
  const active = { id: 'r1', number: 'R-1', amountPaise: 50000, status: 'active', receivedOn: '2026-01-02', mode: 'NEFT' }
  const receiptsList = (tree: unknown) => walk(tree).find(item => item.type === DataList && item.props.label === 'Receipts')!

  it('opening receipts carry the Opening balance badge, normal ones do not', () => {
    const out = collections('accounts', [], [{ ...active, opening: true, number: 'OPEN-1' }, { ...active, id: 'r2', number: 'R-2' }])
    expect(out.match(/Opening balance<\/span>/g)?.length ?? out.split('Opening balance').length - 1).toBeGreaterThanOrEqual(1)
    expect(out).toContain('OPEN-1 (Opening balance)')
    expect(out).not.toContain('R-2 (Opening balance)')
  })

  it('no Request cancellation on cancelled or reversal receipts, nor for roles without recordReceipt', () => {
    const tree = direct(CollectionsView, collectionsProps('accounts', [], []))
    const actions = receiptsList(tree).props.columns.find((column: { key: string }) => column.key === 'actions')
    expect(actions.render({ ...active, status: 'cancelled' })).toBeNull()
    expect(actions.render({ ...active, number: 'R-1-R', reversalOf: 'r1', status: 'cancelled', amountPaise: -50000 })).toBeNull()
    expect(collections('manager', [], [active])).not.toContain('Request cancellation')
    expect(collections('manager', [], [active])).not.toContain('Record receipt')
  })

  const openCancel = () => {
    const tree = direct(CollectionsView, collectionsProps('accounts', [], [active]))
    const actions = receiptsList(tree).props.columns.find((column: { key: string }) => column.key === 'actions')
    actions.render(active).props.onClick()
    const textarea = walk(dialogOf(direct(CollectionsView, collectionsProps('accounts', [], [active])))).find(item => item.type === 'textarea')!
    return (value: string) => textarea.props.onChange({ target: { value } })
  }
  const send = () => buttons(footer(direct(CollectionsView, collectionsProps('accounts', [], [active]))), 'Send for approval')[0].props.onClick()

  it.each([['blank', ''], ['whitespace only', '  \t ']])('a %s reason is refused before any call', async (_name, reason) => {
    openCancel()(reason)
    await send()
    expect(fn.calls).toHaveLength(0)
    expect(hk.table[3]).toBe('Give a reason')
  })

  it('Request cancellation leads to "Sent for approval" with the trimmed reason', async () => {
    openCancel()('  wrong amount  ')
    await send()
    expect(fn.calls[0]).toEqual({ name: 'cancelReceipt', data: { receiptId: 'r1', reason: 'wrong amount' } })
    expect(hk.table[1]).toBeNull()
    expect(seeded(CollectionsView, collectionsProps('accounts', [], [active]))).toContain('Sent for approval: cancel R-1')
  })

  it('a refused cancellation keeps the dialog open with the server message', async () => {
    fn.reply = () => { throw Object.assign(new Error('x'), { code: 'functions/failed-precondition', message: 'The receipt is already cancelled' }) }
    openCancel()('dup')
    await send()
    expect(hk.table[1]).toEqual(active)
    expect(hk.table[3]).toBe('The receipt is already cancelled')
    expect(hk.table[5]).toBe('')
  })

  it('escapes HTML in receipt numbers and references', () => {
    const out = collections('accounts', [{ id: 'p', amount: 1, paid: 0, milestone: '<i>Slab</i>' }], [{ ...active, number: '<script>x</script>', reference: '"><img src=y>' }])
    expect(out).not.toContain('<script>x')
    expect(out).not.toContain('<img src=y')
    expect(out).not.toContain('<i>Slab</i>')
    expect(out).toContain('&lt;script&gt;x&lt;/script&gt;')
  })
})

// ---------------- U6 receipt dialog ----------------
const lists = (paymentModes: object[]) => ({ ...settings, lists: { ...settings.lists, paymentModes } }) as never
const dialogProps = (payments: object[], panelSettings: unknown = settings, onDone = vi.fn()) => ({ booking, payments, settings: panelSettings, onClose: vi.fn(), onDone }) as never
const form = (patch: object = {}) => ({ amount: '', mode: 'NEFT', reference: '', receivedOn: '2026-12-20', opening: false, ...patch })

describe('U6 receiptProblems', () => {
  const today = '2026-12-20'
  const check = (patch: object) => receiptProblems(form({ amount: '100', ...patch }), today)

  it.each([['0', 'Amount must be more than 0'], ['0.00', 'Amount must be more than 0'], ['-5', 'Negative amounts are not allowed'], ['1.005', 'At most 2 decimals are allowed'], ['', 'Not a valid amount: '], ['12abc', 'Not a valid amount: 12abc']])('amount %j -> %s', (amount, message) => {
    expect(check({ amount }).amount).toBe(message)
  })
  it.each(['0.01', '1,00,000.50', '₹ 500', '100.5'])('amount %j is accepted', amount => {
    expect(check({ amount }).amount).toBeUndefined()
  })
  it.each([['blank', ''], ['whitespace only', '   ']])('TDS with a %s challan is refused', (_name, reference) => {
    expect(check({ mode: TDS_MODE, reference }).reference).toBe('Enter the challan number for TDS')
  })
  it('TDS with a challan, and non-TDS without a reference, are fine', () => {
    expect(check({ mode: TDS_MODE, reference: ' 26QB-123 ' })).toEqual({})
    expect(check({ mode: 'NEFT', reference: '' })).toEqual({})
  })
  it('a mode is required (every mode hidden by admin leaves none)', () => {
    expect(check({ mode: '' }).mode).toBe('Pick a mode')
  })
  it('dates: future refused, today allowed, blank required', () => {
    expect(check({ receivedOn: '2026-12-21' }).receivedOn).toBe('The date cannot be in the future')
    expect(check({ receivedOn: '2026-12-20' }).receivedOn).toBeUndefined()
    expect(check({ receivedOn: '' }).receivedOn).toBe('Date is required')
  })
  it('IST vs UTC: at 19:00 UTC on 20 Dec it is already 21 Dec in India, so 21 Dec is not a future date', () => {
    const istToday = istDate(Date.UTC(2026, 11, 20, 19, 0))
    expect(istToday).toBe('2026-12-21')
    expect(receiptProblems(form({ amount: '1', receivedOn: '2026-12-21' }), istToday)).toEqual({})
    expect(receiptProblems(form({ amount: '1', receivedOn: '2026-12-22' }), istToday).receivedOn).toBeDefined()
  })
  it('IST vs UTC: at 18:00 UTC (23:30 IST) it is still the same day in India', () => {
    expect(istDate(Date.UTC(2026, 11, 20, 18, 0))).toBe('2026-12-20')
  })
})

describe('U6 ReceiptDialog', () => {
  const modes = (patch: Record<string, object> = {}) => ['NEFT', 'UPI', 'TDS (26QB)'].map(id => ({ id, label: id, active: true, system: true, ...(patch[id] ?? {}) }))

  it('uses the admin paymentModes list, hides hidden modes and defaults to the first active one', () => {
    const tree = direct(ReceiptDialog, dialogProps([], lists(modes({ NEFT: { active: false } }))))
    const select = walk(tree).find(item => item.type === Select)!
    expect(select.props.options.map((item: { value: string }) => item.value)).toEqual(['UPI', 'TDS (26QB)'])
    expect(select.props.value).toBe('UPI')
  })

  it('TDS check follows the id when admin renames the label', () => {
    const renamed = lists(modes({ 'TDS (26QB)': { label: 'Buyer TDS' } }))
    const select = walk(direct(ReceiptDialog, dialogProps([], renamed))).find(item => item.type === Select)!
    expect(select.props.options.find((item: { value: string }) => item.value === TDS_MODE).label).toBe('Buyer TDS')
    select.props.onChange(TDS_MODE)
    const field = walk(direct(ReceiptDialog, dialogProps([], renamed))).find(item => item.type === Field && item.props.label === 'Challan number')
    expect(field?.props.required).toBe(true)
  })

  it('a custom mode labelled "TDS (26QB)" with another id does not need a challan', () => {
    const lookalike = lists([{ id: 'custom-1', label: 'TDS (26QB)', active: true }])
    const tree = direct(ReceiptDialog, dialogProps([], lookalike))
    expect(walk(tree).some(item => item.type === Field && item.props.label === 'Challan number')).toBe(false)
  })

  it('submitting TDS with a whitespace challan shows the error and records nothing', async () => {
    hk.table = [form({ amount: '100', mode: TDS_MODE, reference: '   ' }), false, '', false]
    await buttons(footer(direct(ReceiptDialog, dialogProps([]))), 'Record receipt')[0].props.onClick()
    expect(fn.calls).toHaveLength(0)
    expect(hk.table[1]).toBe(true)
    expect(seeded(ReceiptDialog, dialogProps([]))).toContain('Enter the challan number for TDS')
  })

  it('errors stay hidden until the first submit', () => {
    hk.table = [form({ amount: '-5' }), false, '', false]
    expect(seeded(ReceiptDialog, dialogProps([]))).not.toContain('Negative amounts are not allowed')
    hk.table = [form({ amount: '-5' }), true, '', false]
    expect(seeded(ReceiptDialog, dialogProps([]))).toContain('Negative amounts are not allowed')
  })

  it('a valid submit sends the trimmed reference and the opening flag, then reports the number', async () => {
    const onDone = vi.fn()
    fn.reply = () => ({ number: 'OPEN-7' })
    hk.table = [form({ amount: '1,500', mode: 'UPI', reference: '  utr9 ', opening: true }), false, '', false]
    await buttons(footer(direct(ReceiptDialog, dialogProps([], settings, onDone))), 'Record receipt')[0].props.onClick()
    expect(fn.calls[0]).toEqual({ name: 'recordReceipt', data: { bookingId: 'B-1', amount: '1,500', mode: 'UPI', reference: 'utr9', receivedOn: '2026-12-20', opening: true } })
    expect(onDone).toHaveBeenCalledWith('OPEN-7')
  })

  it('date input max and default are the IST date, not the UTC one', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(Date.UTC(2026, 11, 20, 19, 0)))
    const out = renderToStaticMarkup(h(ReceiptDialog, dialogProps([])))
    expect(out).toContain('max="2026-12-21"')
    expect(out).toContain('value="2026-12-21"')
  })

  it.each([['0'], ['-5'], ['1.005']])('amount %j shows no allocation preview', amount => {
    hk.table = [form({ amount }), false, '', false]
    expect(seeded(ReceiptDialog, dialogProps([{ id: 'p', amount: 100, paid: 0, due: '2026-01-01', milestone: 'Slab' }]))).not.toContain('This settles')
  })

  it('preview: overflow beyond the balance is kept as advance; already paid rows are skipped; partial rows take only what is left', () => {
    hk.table = [form({ amount: '1,000' }), false, '', false]
    const payments = [
      { id: 'paid', amount: 300, paid: 300, due: '2026-01-01', milestone: 'Booking' },
      { id: 'part', amount: 500, paid: 200, due: '2026-02-01', milestone: 'Slab' },
      { id: 'open', amount: 400, paid: 0, due: '2026-03-01', milestone: 'Roof' },
    ]
    const out = seeded(ReceiptDialog, dialogProps(payments))
    expect(out).toContain('This settles: Slab ₹300, Roof ₹400.')
    expect(out).not.toContain('Booking ₹')
    expect(out).toContain('₹300 is kept as advance.')
  })

  it('preview: when every row is paid the whole amount is advance', () => {
    hk.table = [form({ amount: '250' }), false, '', false]
    const out = seeded(ReceiptDialog, dialogProps([{ id: 'p', amount: 100, paid: 100, due: '2026-01-01' }]))
    expect(out).toContain('Nothing is due on this booking.')
    expect(out).toContain('₹250 is kept as advance.')
  })

  it('preview escapes HTML in milestone names', () => {
    hk.table = [form({ amount: '10' }), false, '', false]
    const out = seeded(ReceiptDialog, dialogProps([{ id: 'p', amount: 100, paid: 0, due: '2026-01-01', milestone: '<img src=z>' }]))
    expect(out).not.toContain('<img src=z>')
    expect(out).toContain('&lt;img src=z&gt;')
  })

  // Fixed bug, kept as a regression: ReceiptDialog.tsx:62-63 - preview lines go through inr(), which rounds to whole rupees, so a ₹1.00 receipt
  // over two 50-paise balances reads "A ₹1, B ₹1" (₹2) and ₹0.40 reads "₹0". The paise maths is right; the text
  // is not. Fix: use inrExact(line.amountPaise / 100) (src/data/util.ts) for preview lines and advance.
  it('preview lines add up to the receipt amount as shown', () => {
    hk.table = [form({ amount: '1.00' }), false, '', false]
    const out = seeded(ReceiptDialog, dialogProps([{ id: 'a', amount: 0.5, paid: 0, due: '2026-01-01', milestone: 'A' }, { id: 'b', amount: 0.5, paid: 0, due: '2026-01-02', milestone: 'B' }]))
    expect(out).toContain('A ₹0.50, B ₹0.50')
  })
})

describe('U6 previewAllocation (paise)', () => {
  const rows = [
    { id: 'late', amount: 100.01, paid: 0, due: '2026-03-01', milestone: 'Late' },
    { id: 'early', amount: 200.02, paid: 50.01, due: '2026-01-01', milestone: 'Early' },
    { id: 'gone', amount: 999, paid: 0, due: '2025-01-01', archived: true },
  ]
  it.each([0, 1, 15001, 15002, 25003, 25004, 1_00_00_000])('lines + advance always equal %i paise exactly', amount => {
    const preview = previewAllocation(amount, rows as never, settings.bookings)
    expect(preview.lines.reduce((sum, line) => sum + line.amountPaise, 0) + preview.advancePaise).toBe(amount)
    expect(preview.lines.some(line => line.rowId === 'gone')).toBe(false)
  })
  it('oldest due first by default; the admin "schedule" order keeps list order', () => {
    expect(previewAllocation(1, rows as never, settings.bookings).lines[0].label).toBe('Early')
    expect(previewAllocation(1, rows as never, { ...settings.bookings, allocationOrder: 'schedule' }).lines[0].label).toBe('Late')
  })
  it('the partial row takes only its balance, off-by-one paisa either side', () => {
    const early = (amount: number) => previewAllocation(amount, rows as never, settings.bookings)
    expect(early(15000).lines).toEqual([expect.objectContaining({ rowId: 'early', amountPaise: 15000 })])
    expect(early(15001).lines).toEqual([expect.objectContaining({ rowId: 'early', amountPaise: 15001 })])
    expect(early(15002).lines.map(line => [line.rowId, line.amountPaise])).toEqual([['early', 15001], ['late', 1]])
    expect(early(25003).advancePaise).toBe(1)
    expect(early(25002).advancePaise).toBe(0)
  })
  it('negative or fractional paise are clamped/rounded rather than throwing', () => {
    expect(previewAllocation(-500, rows as never, settings.bookings)).toMatchObject({ lines: [], advancePaise: 0 })
    expect(previewAllocation(100.6, rows as never, settings.bookings).lines[0].amountPaise).toBe(101)
  })
  it('falls back to the row id when the milestone is missing', () => {
    expect(previewAllocation(1, [{ id: 'm9', amount: 1, paid: 0, due: '2026-01-01' }] as never, settings.bookings).lines[0].label).toBe('m9')
  })
})

describe('Design system', () => {
  it('no confirm() in the U4/U6 sources', async () => {
    const { readFileSync } = await import('node:fs')
    for (const file of ['CustomerKycPanel.tsx', 'CollectionsPanel.tsx', 'ReceiptDialog.tsx']) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8')
      expect(source).not.toMatch(/\b(window\.)?confirm\(/)
      expect(source).not.toMatch(/\balert\(/)
    }
  })
})
