import { createElement as h } from 'react'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

// No jsdom: effects never run under renderToStaticMarkup. The react mock runs the three-dependency
// snapshot effect (useBookingRows) during render so rows can be fed, and lets a test seed a useState slot.
const hooks = vi.hoisted(() => ({
  feed: null as null | { id: string; data: Record<string, unknown> }[],
  seed: null as null | ((init: unknown, index: number) => unknown),
  index: 0,
  runEffects: false,
  calls: [] as { name: string; data: unknown }[],
  reply: null as null | { code: string; message: string },
}))
vi.mock('react', async importOriginal => {
  const real = await importOriginal<typeof import('react')>()
  return {
    ...real,
    default: real,
    useEffect: (effect: () => unknown, deps?: unknown[]) => { if (hooks.runEffects && deps?.length === 3) effect() },
    useState: (init: unknown) => { const index = hooks.index++; return real.useState(hooks.seed ? hooks.seed(init, index) : init) },
  }
})
vi.mock('firebase/firestore', () => ({
  collection: () => ({}), where: () => ({}), query: () => ({}),
  onSnapshot: (_query: unknown, next: (snapshot: unknown) => void) => {
    const docs = hooks.feed
    hooks.feed = null
    if (docs) next({ docs: docs.map(doc => ({ id: doc.id, data: () => doc.data })) })
    return () => undefined
  },
}))
vi.mock('firebase/functions', () => ({
  httpsCallable: (_functions: unknown, name: string) => async (data: unknown) => {
    hooks.calls.push({ name, data })
    if (hooks.reply) throw hooks.reply
    return { data: { ok: true } }
  },
}))
vi.mock('../../firebase', () => ({ db: {}, functions: {} }))

const client = await import('./documentsClient')
const service = await import('../serviceClient')
const { DocumentsPanel } = await import('./DocumentsPanel')
const { AgreementsPanel } = await import('./AgreementsPanel')
const { ChecklistsPanel } = await import('./ChecklistsPanel')
const { HandoverPanel } = await import('./HandoverPanel')
const { DesignChangePanel } = await import('./DesignChangePanel')
const { DEFAULT_CRM_SETTINGS } = await import('../crmSettings')
const { CrmContext } = await import('../context')
const { ROLES } = await import('../../auth/roles')
const { sanitizeBookings } = await import('../../../functions/src/crm/bookingSettingsLib')
const { warrantyEnds } = await import('../../../functions/src/crm/checklistLib')
const { istDate } = await import('../../data/util')

type Settings = typeof DEFAULT_CRM_SETTINGS
const role = (id: string) => ROLES.find(item => item.id === id)!
const item = (id: string, active = true) => ({ id, label: `L-${id}`, active })
const STATUSES = [item('draft'), item('sent'), item('signed')]
const settingsWith = (patch: (copy: Settings) => void = () => undefined): Settings => {
  const copy = structuredClone(DEFAULT_CRM_SETTINGS)
  copy.lists.agreementStatuses = STATUSES
  copy.lists.handoverItems = [item('keys'), item('snag'), item('meter')]
  copy.lists.warranties = [{ ...item('structure'), months: 60 }, { ...item('fittings'), months: 12 }] as never
  copy.lists.loanSteps = [item('sanction'), item('disburse')]
  copy.lists.registrationSteps = [item('stamp')]
  patch(copy)
  return copy
}
const render = (component: unknown, booking: Record<string, unknown>, options: { role?: string; settings?: Settings; customer?: unknown } = {}) => {
  hooks.index = 0
  return renderToStaticMarkup(h(component as never, {
    booking: { id: 'B-1', number: 'BKG/1', status: 'confirmed', ...booking }, customer: options.customer ?? null,
    settings: options.settings ?? settingsWith(), role: role(options.role ?? 'admin'),
  } as never))
}
const withRows = (rows: { id: string; data: Record<string, unknown> }[], draw: () => string) => {
  hooks.runEffects = true
  hooks.feed = rows
  try { return draw() } finally { hooks.runEffects = false; hooks.feed = null }
}
const today = () => istDate(new Date().toISOString())
const shiftDay = (days: number) => istDate(new Date(Date.now() + days * 86_400_000).toISOString())
// The opening <button> tag whose label contains the text ('' when absent).
const buttonTag = (html: string, label: string) => html.split('</button>').map(part => part.slice(part.lastIndexOf('<button'))).find(part => part.startsWith('<button') && part.includes(label))?.split('>')[0] ?? ''
const source = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8')

afterEach(() => { hooks.calls = []; hooks.reply = null; hooks.seed = null; hooks.runEffects = false; hooks.feed = null })

// ---- U5 Documents ---------------------------------------------------------------------------------------------

describe('U5 parseDocument edges', () => {
  it('fills every field with a safe default when the row is empty', () => {
    expect(client.parseDocument('d1', {})).toEqual({
      id: 'd1', kind: '', templateId: '', number: '', version: 1, pdfPath: '', pdfToken: '', issuedAt: '', issuedBy: '',
      portalVisible: false, archived: false, kycWarning: false, kycMissing: [],
    })
  })
  it('treats a string, NaN or Infinity version as version 1, and ignores non-string fields', () => {
    expect(client.parseDocument('d', { version: '2' }).version).toBe(1)
    expect(client.parseDocument('d', { version: Number.NaN }).version).toBe(1)
    expect(client.parseDocument('d', { version: Number.POSITIVE_INFINITY }).version).toBe(1)
    expect(client.parseDocument('d', { number: 42, pdfPath: {}, archived: 'yes', kycMissing: ['PAN', 3, null, 'Aadhaar'] })).toMatchObject({ number: '', pdfPath: '', archived: false, kycMissing: ['PAN', 'Aadhaar'] })
  })
  it('reads a Firestore timestamp, seconds object or epoch as an ISO issuedAt', () => {
    expect(client.parseDocument('d', { issuedAt: { toMillis: () => 0 } }).issuedAt).toBe('1970-01-01T00:00:00.000Z')
    expect(client.parseDocument('d', { issuedAt: { seconds: 60 } }).issuedAt).toBe('1970-01-01T00:01:00.000Z')
    expect(client.parseDocument('d', { issuedAt: 1000 }).issuedAt).toBe('1970-01-01T00:00:01.000Z')
  })
  it('a negative version never outranks a real one', () => {
    const rows = [client.parseDocument('neg', { number: 'N/1', version: -1 }), client.parseDocument('one', { number: 'N/1', version: 1 })]
    expect(client.groupDocuments(rows)[0].current.id).toBe('one')
  })
})

describe('rows carrying execEmail', () => {
  it('documents and design changes parse the same with or without execEmail', () => {
    expect(client.parseDocument('d', { number: 'A/1', execEmail: 'e@x.com' })).toEqual(client.parseDocument('d', { number: 'A/1' }))
    expect(service.parseDesignChange('d', { request: 'r', execEmail: 'e@x.com' })).toEqual(service.parseDesignChange('d', { request: 'r' }))
  })
  it('a document row with execEmail still renders', () => {
    expect(withRows([{ id: 'v', data: { number: 'A/1', execEmail: 'e@x.com' } }], () => render(DocumentsPanel, {}))).toContain('A/1 v1')
  })
})

describe('U5 groupDocuments edges', () => {
  const doc = (id: string, data: Record<string, unknown>) => client.parseDocument(id, data)
  it('returns nothing for no rows', () => {
    expect(client.groupDocuments([])).toEqual([])
  })
  it('skips an archived latest version and keeps it in history', () => {
    const groups = client.groupDocuments([doc('a', { number: 'X/1', version: 1 }), doc('b', { number: 'X/1', version: 2 }), doc('c', { number: 'X/1', version: 3, archived: true })])
    expect(groups[0].current.id).toBe('b')
    expect(groups[0].older.map(row => row.id)).toEqual(['c', 'a'])
  })
  it('keeps both rows when two share a version; the first unarchived one is current', () => {
    const groups = client.groupDocuments([doc('a', { number: 'X/1', version: 2 }), doc('b', { number: 'X/1', version: 2 })])
    expect(groups).toHaveLength(1)
    expect(groups[0].current.id).toBe('a')
    expect(groups[0].older.map(row => row.id)).toEqual(['b'])
  })
  it('groups a row with no number by its own id, never with another numberless row', () => {
    expect(client.groupDocuments([doc('a', {}), doc('b', {})]).map(group => group.number).sort()).toEqual(['a', 'b'])
  })
  it('puts the most recently issued group first', () => {
    const groups = client.groupDocuments([doc('a', { number: 'OLD', issuedAt: '2026-01-01T00:00:00Z' }), doc('b', { number: 'NEW', issuedAt: '2026-06-01T00:00:00Z' })])
    expect(groups.map(group => group.number)).toEqual(['NEW', 'OLD'])
  })
  // BUG: documentsClient.ts:81 falls back to sorted[0] when every version is archived, and DocumentsPanel.tsx:21 then
  // badges an archived row "Current". Fix: leave current unset (or render an "Archived" badge when row.archived).
  it('never badges an archived version as Current when every version is archived', () => {
    const html = withRows([{ id: 'a', data: { number: 'X/1', version: 1, archived: true } }, { id: 'b', data: { number: 'X/1', version: 2, archived: true } }], () => render(DocumentsPanel, {}))
    expect(html).not.toContain('Current')
  })
})

describe('U5 pdfUrl edges', () => {
  it('encodes spaces, slashes, # and ? in the path', () => {
    expect(client.pdfUrl({ pdfPath: 'docs/B 1/a#b?.pdf', pdfToken: 't' }, 'bkt')).toBe('https://firebasestorage.googleapis.com/v0/b/bkt/o/docs%2FB%201%2Fa%23b%3F.pdf?alt=media&token=t')
  })
  it('gives no link without a token, and the panel shows a dash instead of a button', () => {
    expect(client.pdfUrl({ pdfPath: 'a.pdf', pdfToken: '' })).toBe('')
    const html = withRows([{ id: 'a', data: { number: 'X/1', version: 1, pdfPath: 'a.pdf' } }], () => render(DocumentsPanel, {}))
    expect(html).not.toContain('Open PDF')
    expect(html).toContain('—')
  })
  it('uses the default bucket', () => {
    expect(client.pdfUrl({ pdfPath: 'a.pdf', pdfToken: 't' })).toContain('/b/regal-park-crm.firebasestorage.app/o/a.pdf')
  })
  // BUG: documentsClient.ts:71 interpolates pdfToken raw, so a token with & + or = changes the query string.
  // Fix: `token=${encodeURIComponent(row.pdfToken)}`.
  it('encodes the token', () => {
    expect(client.pdfUrl({ pdfPath: 'a.pdf', pdfToken: 'a&b+c=d' }, 'bkt')).toBe('https://firebasestorage.googleapis.com/v0/b/bkt/o/a.pdf?alt=media&token=a%26b%2Bc%3Dd')
  })
})

describe('U5 DocumentsPanel', () => {
  const rows = [
    { id: 'v1', data: { number: 'ALT/1', version: 1, issuedAt: '2026-01-01T05:00:00Z', issuedBy: 'a@x.com', pdfPath: 'p1.pdf', pdfToken: 't1' } },
    { id: 'v2', data: { number: 'ALT/1', version: 2, issuedAt: '2026-02-01T05:00:00Z', issuedBy: 'a@x.com', pdfPath: 'p2.pdf', pdfToken: 't2', kycWarning: true, kycMissing: ['PAN', 'Address proof'] } },
  ]
  it('lists the newest version first as Current and the older as Superseded, with the token link', () => {
    const html = withRows(rows, () => render(DocumentsPanel, {}))
    expect(html.indexOf('ALT/1 v2')).toBeGreaterThan(-1)
    expect(html.indexOf('ALT/1 v2')).toBeLessThan(html.indexOf('ALT/1 v1'))
    expect(html.indexOf('Current')).toBeLessThan(html.indexOf('Superseded'))
    expect(html).toContain('o/p2.pdf?alt=media&amp;token=t2')
  })
  it('warns about KYC with a badge and a missing-items banner, and still offers issuing', () => {
    const html = withRows(rows, () => render(DocumentsPanel, {}))
    expect(html).toContain('KYC incomplete')
    expect(html).toContain('ALT/1 was issued with KYC missing: PAN; Address proof')
    expect(html).toContain('Issue document')
  })
  it('shows no missing banner when kycWarning has no listed items', () => {
    const html = withRows([{ id: 'v', data: { number: 'A/1', kycWarning: true } }], () => render(DocumentsPanel, {}))
    expect(html).toContain('KYC incomplete')
    expect(html).not.toContain('was issued with KYC missing')
  })
  it('shows issued time in IST', () => {
    const html = withRows([{ id: 'v', data: { number: 'A/1', issuedAt: '2026-03-04T20:00:00Z', issuedBy: 'z@x.com' } }], () => render(DocumentsPanel, {}))
    expect(html).toContain('05 Mar 2026')
  })
  it('escapes HTML in the number and issuer', () => {
    const html = withRows([{ id: 'v', data: { number: '<b>N</b>', issuedBy: '<img src=x onerror=alert(1)>' } }], () => render(DocumentsPanel, {}))
    expect(html).not.toContain('<img src=x')
    expect(html).not.toContain('<b>N</b>')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
  })
  it('issue control: issueDocument roles only, never on a cancelled booking', () => {
    expect(render(DocumentsPanel, {}, { role: 'accounts' })).toContain('Issue document')
    expect(render(DocumentsPanel, {}, { role: 'manager' })).toContain('Issue document')
    expect(render(DocumentsPanel, {}, { role: 'executive' })).not.toContain('Issue document')
    expect(render(DocumentsPanel, { status: 'cancelled' })).not.toContain('Issue document')
    expect(render(DocumentsPanel, {}, { role: 'accounts', settings: settingsWith(copy => { copy.bookings.roles.issueDocument = ['admin'] }) })).not.toContain('Issue document')
  })
  it('disables issuing when every template is hidden', () => {
    const html = render(DocumentsPanel, {}, { settings: settingsWith(copy => { copy.bookings.templates = copy.bookings.templates.map(template => ({ ...template, hidden: true })) }) })
    expect(buttonTag(html, 'Issue document')).toContain('disabled')
  })
  it('shows the empty state with no rows', () => {
    expect(withRows([], () => render(DocumentsPanel, {}))).toContain('No documents issued yet.')
  })
})

// ---- U5 Agreements --------------------------------------------------------------------------------------------

describe('U5 agreementView edges', () => {
  it('empty list: no next step, no re-issue', () => {
    expect(client.agreementView([], { status: 'draft', version: 3 })).toEqual({ current: 'draft', version: 3, next: null, canReissue: false })
  })
  it('last status: re-issue only', () => {
    expect(client.agreementView(STATUSES, { status: 'signed', version: 2 })).toMatchObject({ next: null, canReissue: true })
  })
  it('skips a hidden next step', () => {
    expect(client.agreementView([item('draft'), item('sent', false), item('signed')], { status: 'draft' }).next?.id).toBe('signed')
  })
  it('a status no longer in the list starts from the first active one and cannot be re-issued', () => {
    expect(client.agreementView(STATUSES, { status: 'gone' })).toMatchObject({ next: { id: 'draft' }, canReissue: false })
  })
  it('treats a non-number version as 0', () => {
    expect(client.agreementView(STATUSES, { status: 'draft', version: '4' }).version).toBe(0)
  })
  it('the current status hidden: the next active step is still offered', () => {
    expect(client.agreementView([item('draft'), item('sent', false), item('signed')], { status: 'sent' }).next?.id).toBe('signed')
  })
  // BUG: documentsClient.ts:97 sets canReissue from the position alone. The server (functions/src/bookings.ts:183)
  // refuses any hidden status as "Unknown agreement status", so the Re-issue button always fails.
  // Fix: `canReissue: from >= 0 && statuses[from].active`.
  it('does not offer a re-issue of a hidden current status', () => {
    expect(client.agreementView([item('draft'), item('sent', false), item('signed')], { status: 'sent' }).canReissue).toBe(false)
  })
})

describe('U5 AgreementsPanel', () => {
  it('ATS and ATB each show a next step and a re-issue, and e-sign stays disabled', () => {
    const html = render(AgreementsPanel, { ats: { status: 'draft', version: 1 }, atb: { status: 'sent', version: 2 } })
    expect(html).toContain('Move to L-sent')
    expect(html).toContain('Move to L-signed')
    expect(html).toContain('Re-issue L-draft')
    expect(html).toContain('Re-issue L-sent')
    expect(html.match(/disabled="" title="E-sign is not connected yet"|title="E-sign is not connected yet"[^>]*disabled/g)?.length ?? 0).toBe(2)
  })
  it('not started: no re-issue, first step offered, no version text', () => {
    const html = render(AgreementsPanel, {})
    expect(html).toContain('Not started')
    expect(html).not.toContain('Re-issue')
    expect(html).not.toContain('Version')
    expect(html).toContain('Move to L-draft')
  })
  it('last status: no Move button', () => {
    const html = render(AgreementsPanel, { ats: { status: 'signed', version: 1 }, atb: { status: 'signed', version: 1 } })
    expect(html).not.toContain('Move to')
    expect(html).toContain('Re-issue L-signed')
  })
  it('empty status list: only the disabled e-sign buttons', () => {
    const html = render(AgreementsPanel, {}, { settings: settingsWith(copy => { copy.lists.agreementStatuses = [] }) })
    expect(html).not.toContain('Move to')
    expect(html).not.toContain('Re-issue')
    expect(html).toContain('E-sign')
  })
  it('a status removed from the list shows its raw id', () => {
    expect(render(AgreementsPanel, { ats: { status: 'old-status' } })).toContain('old-status')
  })
  it('roles: executive and cancelled bookings get no step buttons; e-sign is always shown disabled', () => {
    for (const html of [render(AgreementsPanel, { ats: { status: 'draft' } }, { role: 'executive' }), render(AgreementsPanel, { status: 'cancelled', ats: { status: 'draft' } })]) {
      expect(html).not.toContain('Move to')
      expect(html).not.toContain('Re-issue')
      expect(buttonTag(html, 'E-sign')).toContain('disabled')
    }
  })
})

// ---- U7 Loan and registration ---------------------------------------------------------------------------------

describe('U7 stepViews edges', () => {
  it('no stored ticks: every active item pending', () => {
    expect(client.stepViews([item('a')], undefined)).toEqual([{ id: 'a', label: 'L-a', done: false, by: '', at: '' }])
  })
  it('a truthy but non-true done is not done', () => {
    expect(client.stepViews([item('a')], { items: { a: { done: 'yes', by: 7 } } })[0]).toMatchObject({ done: false, by: '' })
  })
  it('an item hidden after it was ticked drops out of the count', () => {
    const rows = client.stepViews([item('a'), item('b', false)], { items: { a: { done: true }, b: { done: true } } })
    expect(client.progressOf(rows)).toEqual({ done: 1, total: 1 })
  })
  it('empty list gives 0 of 0', () => {
    expect(client.progressOf(client.stepViews([], { items: { a: { done: true } } }))).toEqual({ done: 0, total: 0 })
  })
})

describe('U7 checklist ticks go to the bookingChecklistStep callable', () => {
  it('sends booking, track, step and the new done value', async () => {
    expect(await client.setChecklistStep('B-1', 'loan', 'sanction', true)).toEqual({ ok: true, data: { ok: true } })
    await client.setChecklistStep('B-1', 'registration', 'stamp', false)
    expect(hooks.calls).toEqual([
      { name: 'bookingChecklistStep', data: { bookingId: 'B-1', track: 'loan', stepId: 'sanction', done: true } },
      { name: 'bookingChecklistStep', data: { bookingId: 'B-1', track: 'registration', stepId: 'stamp', done: false } },
    ])
  })
  it('shows the server refusal for an unknown or hidden step, and Not permitted for a role refusal', async () => {
    hooks.reply = { code: 'functions/invalid-argument', message: 'Unknown step' }
    expect(await client.setChecklistStep('B-1', 'loan', 'gone', true)).toEqual({ ok: false, error: 'Unknown step' })
    hooks.reply = { code: 'functions/permission-denied', message: 'Not permitted' }
    expect(await client.setChecklistStep('B-1', 'loan', 'sanction', true)).toEqual({ ok: false, error: 'Not permitted' })
    hooks.reply = { code: 'functions/internal', message: 'stack trace' }
    expect(await client.setChecklistStep('B-1', 'loan', 'sanction', true)).toEqual({ ok: false, error: 'Request failed. Try again.' })
    hooks.reply = { code: 'functions/not-found', message: '   ' }
    expect(await client.setChecklistStep('B-1', 'loan', 'sanction', true)).toEqual({ ok: false, error: 'Request failed. Try again.' })
  })
})

describe('U7 ChecklistsPanel', () => {
  const ticked = { loan: { items: { sanction: { done: true, by: 'pat@x.com', at: '2026-03-04T20:00:00Z' } } } }
  const crm = { user: { email: 'me@x.com', name: 'Me' }, schedule: () => undefined } as never
  it('shows who and when in IST, with Undo on done and Mark done on pending', () => {
    const html = render(ChecklistsPanel, ticked)
    expect(html).toContain('pat@x.com · 05 Mar 2026')
    expect(html).toContain('Undo')
    expect(html).toContain('Mark done')
    expect(html).toContain('Home loan (1 of 2)')
  })
  it('Create task only inside the CRM context, and only for pending steps', () => {
    expect(render(ChecklistsPanel, ticked)).not.toContain('Create task')
    hooks.index = 0
    const html = renderToStaticMarkup(h(CrmContext.Provider, { value: crm }, h(ChecklistsPanel, { booking: { id: 'B-1', status: 'confirmed', ...ticked }, customer: null, settings: settingsWith(), role: role('admin') } as never)))
    // sanction is done; disburse (loan) and stamp (registration) are pending
    // DataList renders each row twice (table and narrow-screen cards)
    expect(html.match(/Create task/g)).toHaveLength(4)
  })
  it('handover role decides done/undo; executive and cancelled see none', () => {
    expect(render(ChecklistsPanel, ticked, { role: 'accounts' })).toContain('Mark done')
    expect(render(ChecklistsPanel, ticked, { role: 'executive' })).not.toMatch(/Mark done|Undo/)
    expect(render(ChecklistsPanel, { ...ticked, status: 'cancelled' })).not.toMatch(/Mark done|Undo/)
  })
  it('zero steps shows the admin hint', () => {
    const html = render(ChecklistsPanel, {}, { settings: settingsWith(copy => { copy.lists.loanSteps = []; copy.lists.registrationSteps = [] }) })
    expect(html).toContain('Home loan (0 of 0)')
    expect(html).toContain('No steps are set up')
  })
})

// ---- U7 Handover ----------------------------------------------------------------------------------------------

describe('U7 underDlp and warranty edges', () => {
  it('DLP ending today is still under DLP; yesterday is ended; missing is never under DLP', () => {
    expect(client.underDlp('2026-06-01', '2026-06-01')).toBe(true)
    expect(client.underDlp('2026-05-31', '2026-06-01')).toBe(false)
    expect(client.underDlp('', '2026-06-01')).toBe(false)
  })
  it('warranty months of 0, missing, negative or fractional give no end date', () => {
    expect(warrantyEnds([{ id: 'zero', warrantyMonths: 0 }, { id: 'none' }, { id: 'neg', warrantyMonths: -1 }, { id: 'half', warrantyMonths: 1.5 }, { id: 'ok', warrantyMonths: 12 }], '2026-01-31')).toEqual({ ok: '2027-01-31' })
  })
  it('requireChecklist missing in stored settings is sanitised to true', () => {
    expect(sanitizeBookings({}).handover.requireChecklist).toBe(true)
    expect(sanitizeBookings({ handover: {} }).handover.requireChecklist).toBe(true)
    expect(sanitizeBookings({ handover: { requireChecklist: 'no' } }).handover.requireChecklist).toBe(true)
    expect(sanitizeBookings({ handover: { requireChecklist: false } }).handover.requireChecklist).toBe(false)
  })
  it('the handover role defaults to the issueDocument list when unset', () => {
    expect(sanitizeBookings({ roles: { issueDocument: ['accounts'] } }).roles.handover).toEqual(['accounts'])
  })
})

describe('U7 HandoverPanel before possession', () => {
  const allTicked = { handover: { items: { keys: { done: true }, snag: { done: true }, meter: { done: true } } } }
  const someTicked = { handover: { items: { keys: { done: true, by: 'k@x.com', at: '2026-03-04T20:00:00Z' } } } }
  const relaxed = settingsWith(copy => { copy.bookings.handover.requireChecklist = false })
  const recordButton = (html: string) => buttonTag(html, 'Record possession')
  it('ticking: Tick on pending, Undo on done, who and when shown', () => {
    const html = render(HandoverPanel, someTicked)
    expect(html).toContain('Handover (1 of 3)')
    expect(html).toContain('Undo')
    expect(html).toContain('Tick')
    expect(html).toContain('k@x.com · 05 Mar 2026')
  })
  it('requireChecklist true: possession disabled until every item is ticked', () => {
    const html = render(HandoverPanel, someTicked)
    expect(recordButton(html)).toContain('disabled')
    expect(html).toContain('Tick every item before recording possession.')
  })
  it('every item ticked: possession enabled, no reminder', () => {
    const html = render(HandoverPanel, allTicked)
    expect(html).toContain('Handover (3 of 3)')
    expect(recordButton(html)).not.toContain('disabled')
    expect(html).not.toContain('Tick every item')
  })
  it('zero items: possession enabled with the admin hint', () => {
    const html = render(HandoverPanel, {}, { settings: settingsWith(copy => { copy.lists.handoverItems = [] }) })
    expect(html).toContain('Handover (0 of 0)')
    expect(html).toContain('No handover items are set up')
    expect(recordButton(html)).not.toContain('disabled')
  })
  it('an item hidden after it was ticked does not block or count', () => {
    const settings = settingsWith(copy => { copy.lists.handoverItems = [item('keys'), item('snag', false)] })
    const html = render(HandoverPanel, { handover: { items: { keys: { done: true }, snag: { done: true } } } }, { settings })
    expect(html).toContain('Handover (1 of 1)')
    expect(recordButton(html)).not.toContain('disabled')
  })
  it('requireChecklist false: possession enabled with items pending', () => {
    const html = render(HandoverPanel, someTicked, { settings: relaxed })
    expect(recordButton(html)).not.toContain('disabled')
    expect(html).not.toContain('Tick every item')
  })
  it('requireChecklist false: the confirm dialog lists exactly the unticked items', () => {
    hooks.seed = (init, index) => (index === 1 ? true : init) // HandoverPanel's second useState is `asking`
    const html = render(HandoverPanel, someTicked, { settings: relaxed })
    expect(html).toContain('role="dialog"')
    expect(html).toContain('These items will be recorded as skipped: L-snag, L-meter.')
    expect(html).not.toContain('skipped: L-keys')
  })
  it('roles: executive and cancelled bookings get no Tick and no Record possession', () => {
    for (const html of [render(HandoverPanel, someTicked, { role: 'executive' }), render(HandoverPanel, { ...someTicked, status: 'cancelled' })]) {
      expect(html).not.toContain('Record possession')
      expect(html).not.toMatch(/>Tick<|>Undo</)
    }
  })
  it('roles: a role added only to handover can tick; removing it from handover hides ticks', () => {
    const settings = settingsWith(copy => { copy.bookings.roles.handover = ['executive'] })
    expect(render(HandoverPanel, someTicked, { role: 'executive', settings })).toContain('Tick')
    expect(render(HandoverPanel, someTicked, { role: 'manager', settings })).not.toContain('Record possession')
  })
  it('caps the possession date at today (IST)', () => {
    expect(render(HandoverPanel, allTicked)).toContain(`max="${today()}"`)
  })
})

describe('U7 HandoverPanel after possession', () => {
  const after = (handover: Record<string, unknown>, settings?: Settings) =>
    render(HandoverPanel, { handover: { items: { keys: { done: true } }, possessionOn: '2026-01-10', possessionBy: 'p@x.com', ...handover } }, { settings })
  it('shows skipped items by label, Skipped badges, DLP badge and warranty end dates', () => {
    const html = after({ skippedItems: ['snag', 'meter'], dlpEndsOn: shiftDay(30), warrantyEnds: { structure: '2031-01-10', fittings: '2027-01-10' } })
    expect(html).toContain('not ticked: L-snag, L-meter.')
    expect(html.match(/>Skipped</g)?.length).toBe(4) // two rows, each drawn as a table row and a card
    expect(html).toContain('Under DLP')
    expect(html).toContain('L-structure warranty until 10 Jan 2031')
    expect(html).toContain('L-fittings warranty until 10 Jan 2027')
  })
  it('no more ticking or recording once possessed', () => {
    const html = after({ dlpEndsOn: shiftDay(30) })
    expect(html).not.toContain('Record possession')
    expect(html).not.toMatch(/>Tick<|>Undo</)
  })
  it('DLP ending today is Under DLP', () => {
    expect(after({ dlpEndsOn: today() })).toContain('Under DLP')
  })
  it('DLP that ended yesterday shows DLP ended', () => {
    const html = after({ dlpEndsOn: shiftDay(-1) })
    expect(html).toContain('DLP ended')
    expect(html).not.toContain('Under DLP')
  })
  it('DLP missing never claims Under DLP and says No DLP', () => {
    const html = after({})
    expect(html).not.toContain('Under DLP')
    expect(html).toContain('No DLP')
  })
  it('no warranty lines when warrantyEnds is missing or empty; an unknown warranty id falls back to the id', () => {
    expect(after({ dlpEndsOn: today() })).not.toContain('warranty until')
    expect(after({ dlpEndsOn: today(), warrantyEnds: {} })).not.toContain('warranty until')
    expect(after({ dlpEndsOn: today(), warrantyEnds: { removed: '2027-01-01' } })).toContain('removed warranty until 01 Jan 2027')
  })
  it('a skipped item later removed from the list shows its id', () => {
    expect(after({ skippedItems: ['gone'], dlpEndsOn: today() })).toContain('not ticked: gone.')
  })
  it('escapes HTML in who gave possession', () => {
    const html = after({ possessionBy: '<script>x()</script>', dlpEndsOn: today() })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
  })
})

// ---- U10 Design changes ---------------------------------------------------------------------------------------

describe('U10 quoteError edges', () => {
  it.each([[''], ['   '], ['0'], ['-5'], ['abc'], ['1,000'], ['Infinity'], ['-0']])('refuses %j', raw => {
    expect(service.quoteError(raw)).toBe('Enter the quote in rupees')
  })
  it.each([['0.5'], ['10.25'], ['1e-1']])('refuses the decimal %j as not whole', raw => {
    expect(service.quoteError(raw)).toBe('Enter a whole rupee amount')
  })
  it.each([['1'], [' 2500 '], ['10.0'], ['1000000000000']])('accepts %j', raw => {
    expect(service.quoteError(raw)).toBe('')
  })
  // BUG: serviceClient.ts:67-71 accepts any finite whole number, but the server (functions/src/designChanges.ts:56)
  // refuses above MAX_QUOTE_RUPEES (1e12) with "must be a whole number of rupees above 0", a misleading message.
  // Fix: `if (value > 1e12) return 'Enter at most ₹1,00,00,00,00,000'` (or !Number.isSafeInteger(value * 100)).
  it('refuses an amount above the server limit in the UI', () => {
    expect(service.quoteError('99999999999999999999')).not.toBe('')
  })
})

describe('U10 parseDesignChange edges', () => {
  it('missing fields and a non-number quote come out empty', () => {
    expect(service.parseDesignChange('d', { quotePaise: '500' })).toEqual({ id: 'd', bookingId: '', request: '', status: '', quotePaise: null, requestedBy: '', requestedAt: '', quoteDocumentId: '', history: [] })
  })
  it('a zero quote is kept', () => {
    expect(service.parseDesignChange('d', { quotePaise: 0 }).quotePaise).toBe(0)
  })
})

describe('U10 DesignChangePanel', () => {
  const rows = [
    { id: 'r1', data: { request: '<b>Move wall</b>', status: 'requested', requestedBy: 'a@x.com', requestedAt: '2026-03-04T20:00:00Z' } },
    { id: 'q1', data: { request: 'Extra socket', status: 'quoted', quotePaise: 123456700 } },
    { id: 'h1', data: { request: 'Huge', status: 'quoted', quotePaise: 100_000_000_000_000 } },
  ]
  it('request → quote → approve or reject, with the quote shown via inr', () => {
    const html = withRows(rows, () => render(DesignChangePanel, {}))
    expect(html).toContain('Send quote')
    expect(html).toContain('₹12,34,567')
    expect(html).toContain('Approve for buyer')
    expect(html).toContain('Reject')
    expect(html).toContain('Log request')
  })
  it('a huge quote is grouped the Indian way', () => {
    expect(withRows(rows, () => render(DesignChangePanel, {}))).toContain('₹10,00,00,00,00,000')
  })
  it('shows the request time in IST and escapes HTML in the request', () => {
    const html = withRows(rows, () => render(DesignChangePanel, {}))
    expect(html).toContain('05 Mar 2026')
    expect(html).not.toContain('<b>Move wall</b>')
    expect(html).toContain('&lt;b&gt;Move wall&lt;/b&gt;')
  })
  it('roles: executive can only log a request; nobody acts on a cancelled booking', () => {
    const exec = withRows(rows, () => render(DesignChangePanel, {}, { role: 'executive' }))
    expect(exec).not.toContain('Send quote')
    expect(exec).not.toContain('Approve for buyer')
    expect(exec).toContain('Log request')
    const cancelled = withRows(rows, () => render(DesignChangePanel, { status: 'cancelled' }))
    expect(cancelled).not.toMatch(/Send quote|Approve for buyer|Log request/)
  })
  it('roles: quoting follows issueDocument and approving follows confirm', () => {
    const settings = settingsWith(copy => { copy.bookings.roles.issueDocument = ['admin']; copy.bookings.roles.confirm = ['admin', 'accounts'] })
    const html = withRows(rows, () => render(DesignChangePanel, {}, { role: 'accounts', settings }))
    expect(html).not.toContain('Send quote')
    expect(html).toContain('Approve for buyer')
  })
  it('the Log request button starts disabled', () => {
    expect(buttonTag(render(DesignChangePanel, {}), 'Log request')).toContain('disabled')
  })
})

// ---- Design system --------------------------------------------------------------------------------------------

describe('design system in the U5/U7/U10 files', () => {
  const files = ['./DocumentsPanel.tsx', './AgreementsPanel.tsx', './ChecklistsPanel.tsx', './HandoverPanel.tsx', './DesignChangePanel.tsx', '../../pages/ServiceRequests.tsx']
  it.each(files)('%s: no window.confirm/alert, no raw toLocale dates, no fixed pixel widths', file => {
    const text = source(file)
    expect(text).not.toMatch(/(^|[^\w.])(window\.)?(confirm|alert|prompt)\(/m)
    expect(text).not.toMatch(/toLocale(Date|Time)?String/)
    expect(text).not.toMatch(/width:\s*['"]?\d{3,}px/)
  })
  it.each(files)('%s: components come from src/ui only', file => {
    const text = source(file)
    const rendered = new Set([...text.matchAll(/<([A-Z]\w*)/g)].map(match => match[1]))
    for (const [, names, from] of text.matchAll(/import\s+\{([^}]*)\}\s+from\s+'([^']+)'/g)) {
      for (const name of names.split(',').map(part => part.replace(/^type\s+/, '').trim())) {
        if (rendered.has(name) && !from.includes('/ui/')) throw new Error(`${file} renders ${name} from ${from}`)
      }
    }
  })
})
