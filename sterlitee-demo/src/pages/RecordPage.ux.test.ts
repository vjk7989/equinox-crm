import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({}))
vi.mock('firebase/storage', () => ({}))
vi.mock('../firebase', () => ({ db: {}, storage: {} }))

const { CommButtons, PhoneLink, useStartCall } = await import('../crm/RecordWorkspace')
const { RecordPage } = await import('./RecordPage')
const { CrmContext } = await import('../crm/context')
const { LEAD_CONFIG, DEAL_CONFIG } = await import('../crm/recordConfig')
const { DEFAULT_STATUSES, DEFAULT_DEAL_STAGE_RULES } = await import('../crm/leadStatuses')
const { CALL_START_DEBOUNCE_MS, QUICK_CALL_OUTCOMES } = await import('../auth/leadActivities')
const { ROLES } = await import('../auth/roles')

type Row = Record<string, any>
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const pageSource = read('./RecordPage.tsx')
const css = read('../styles/mobile-record.css')

// Minimal controller: only what CommButtons/PhoneLink/useStartCall touch.
const makeCtl = (canWrite = true) => ({
  config: LEAD_CONFIG, canWrite,
  log: vi.fn(async () => undefined), setTab: vi.fn(), setCompose: vi.fn(),
}) as any
const LEAD: Row = { id: 'L-1', name: 'Asha', phone: '+91 98765 43210', email: '', status: DEFAULT_STATUSES[0].id, exec: 'Ravi' }

// Render once on the server and capture what the hook/component produced, then drive it outside render.
function capture<TValue>(produce: () => TValue): TValue {
  let out: TValue | undefined
  renderToStaticMarkup(createElement(() => { out = produce(); return null }))
  return out as TValue
}
const findAll = (node: ReactNode, test: (el: ReactElement<any>) => boolean, acc: ReactElement<any>[] = []): ReactElement<any>[] => {
  if (Array.isArray(node)) node.forEach(child => findAll(child, test, acc))
  else if (isValidElement(node)) {
    const el = node as ReactElement<any>
    if (test(el)) acc.push(el)
    findAll(el.props.children, test, acc)
  }
  return acc
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('A: useStartCall is the one call starter (debounce shared by header link and Call button)', () => {
  it('logs "Call started" once per window and always opens the call tab', () => {
    const ctl = makeCtl()
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    const start = capture(() => useStartCall(LEAD, ctl))
    start(); start()
    expect(ctl.log).toHaveBeenCalledTimes(1)
    expect(ctl.log).toHaveBeenCalledWith('call', 'Call started', { phone: '+919876543210', event: 'started' })
    expect(ctl.setTab).toHaveBeenCalledTimes(2)
    expect(ctl.setTab).toHaveBeenLastCalledWith('call')
    now.mockReturnValue(1_800_000_000_000 + CALL_START_DEBOUNCE_MS - 1); start()
    expect(ctl.log).toHaveBeenCalledTimes(1)
    now.mockReturnValue(1_800_000_000_000 + CALL_START_DEBOUNCE_MS); start()
    expect(ctl.log).toHaveBeenCalledTimes(2)
  })

  it('header PhoneLink and CommButtons Call both wire the same startCall (no second log on cross-tap)', () => {
    const ctl = makeCtl()
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    const { start, link, comm } = capture(() => {
      const start = useStartCall(LEAD, ctl)
      return { start, link: PhoneLink({ record: LEAD, ctl, startCall: start }), comm: CommButtons({ record: LEAD, ctl, onCall: start }) }
    })
    const linkEl = link as ReactElement<any>
    const callEl = findAll(comm, el => el.type === 'a' && String(el.props.href).startsWith('tel:'))[0]
    expect(linkEl.props.href).toBe('tel:+919876543210')
    expect(linkEl.props.onClick).toBe(start)
    expect(callEl.props.onClick).toBe(start)
    linkEl.props.onClick(); callEl.props.onClick()
    expect(ctl.log).toHaveBeenCalledTimes(1)
  })

  it('CommButtons without onCall (RecordDrawer) still logs a call through its own starter', () => {
    const ctl = makeCtl()
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    const comm = capture(() => CommButtons({ record: LEAD, ctl }))
    const callEl = findAll(comm, el => el.type === 'a' && String(el.props.href).startsWith('tel:'))[0]
    callEl.props.onClick(); callEl.props.onClick()
    expect(ctl.log).toHaveBeenCalledTimes(1)
    expect(ctl.setTab).toHaveBeenCalledWith('call')
  })

  it.each([['', null], ['   ', null]])('PhoneLink renders nothing for blank phone %j', phone => {
    expect(capture(() => PhoneLink({ record: { ...LEAD, phone }, ctl: makeCtl(), startCall: () => undefined }))).toBeNull()
  })

  it('PhoneLink is plain text (no tel:) for view-only users and for numbers with no digits', () => {
    const viewOnly = renderToStaticMarkup(createElement(PhoneLink, { record: LEAD, ctl: makeCtl(false), startCall: () => undefined }))
    expect(viewOnly).not.toContain('tel:')
    expect(viewOnly).toContain('+91 98765 43210')
    const noDigits = renderToStaticMarkup(createElement(PhoneLink, { record: { ...LEAD, phone: 'n/a' }, ctl: makeCtl(), startCall: () => undefined }))
    expect(noDigits).not.toContain('tel:')
  })
})

// RecordPage rendered on the server; phone width is simulated by stubbing matchMedia.
const crm = (overrides: Partial<Record<string, unknown>> = {}) => ({
  statuses: DEFAULT_STATUSES, groups: [], dealStageRules: DEFAULT_DEAL_STAGE_RULES, templates: [], whatsappConfig: {} as any, visits: [],
  user: { email: 'a@x.in', name: 'Admin' }, role: ROLES.find(r => r.id === 'admin')!, canWriteLeads: true, canWriteDeals: true, isAdmin: true,
  roleOf: () => 'admin', notify: () => undefined, patchLead: () => undefined, changeLeadStatus: async () => undefined, patchDeal: () => undefined,
  changeDealStage: async () => undefined, schedule: () => undefined, staffNames: [], ...overrides,
}) as any
const renderPage = (opts: { phone: boolean | null; record?: Row; config?: any; crmOverrides?: Record<string, unknown>; onDelete?: () => void; convert?: any }) => {
  if (opts.phone !== null) vi.stubGlobal('matchMedia', (query: string) => ({ matches: opts.phone && /max-width:\s*600px/.test(query), addEventListener() {}, removeEventListener() {} }))
  else vi.stubGlobal('matchMedia', undefined)
  return renderToStaticMarkup(createElement(CrmContext.Provider, { value: crm(opts.crmOverrides) },
    createElement(RecordPage, { record: opts.record ?? LEAD, config: opts.config ?? LEAD_CONFIG, canAssign: true, staff: [], onBack: () => undefined, onArchive: opts.onDelete, convert: opts.convert })))
}
const bar = (html: string) => {
  const from = html.indexOf('class="lead-actions"')
  return from < 0 ? '' : html.slice(from, html.indexOf('class="lead-grid"'))
}
const head = (html: string) => html.slice(0, html.indexOf('class="lead-actions"'))
const labels = (fragment: string) => [...fragment.matchAll(/<(?:a|button)\b[^>]*>([\s\S]*?)<\/(?:a|button)>/g)].map(m => m[1].replace(/<[^>]*>/g, '').trim())

describe('A: phone (<=600px) lead record', () => {
  it('bottom bar holds Call, WhatsApp, Log call, More (Email and Merge are class-hidden)', () => {
    const html = renderPage({ phone: true, onDelete: () => undefined, convert: { units: [], onBook: () => undefined } })
    const items = labels(bar(html))
    expect(items).toEqual(expect.arrayContaining(['Call', 'WhatsApp', 'Log call', 'More']))
    for (const gone of ['Schedule visit', 'Add task', 'Send template', 'Convert to deal', 'Edit', 'Archive lead']) expect(items).not.toContain(gone)
    expect(bar(html)).not.toContain('<select')
    expect(css).toMatch(/\.lead-actions \.comm \.comm-email,\.lead-actions \.comm \.comm-merge\{display:none\}/)
    expect(css).not.toContain('nth-child')
  })

  it('Merge: comm button carries comm-merge on desktop, More menu item only on phones, both admin-only', () => {
    const comm = readFileSync(fileURLToPath(new URL('../crm/RecordWorkspace.tsx', import.meta.url)), 'utf8')
    expect(comm).toContain('className="comm-email"')
    expect(comm).toContain('className="comm-merge"')
    expect(comm).not.toContain('<button')
    expect(pageSource).toContain('const canMerge = isAdmin && lead')
    expect(pageSource).toMatch(/\{phoneView && canMerge && <button[^\n]*setMerging\(true\)[^\n]*>Merge with another lead<\/button>\}/)
    expect(pageSource).toContain('onMerge={canMerge ?')
  })

  it('More is a closed menu button by default (aria-expanded=false, no menu rendered)', () => {
    const html = bar(renderPage({ phone: true }))
    expect(html).toMatch(/aria-haspopup="menu" aria-expanded="false"/)
    expect(html).not.toContain('role="menu"')
  })

  it('status select moves to the header, phone shows as tel: link', () => {
    const top = head(renderPage({ phone: true }))
    expect(top).toMatch(/class="inline-sel lead-status"[\s\S]*<select/)
    expect(top).toContain('class="lead-tel" href="tel:+919876543210"')
  })

  it('view-only user: no status select in header, phone is plain text, Log call disabled', () => {
    const html = renderPage({ phone: true, crmOverrides: { canWriteLeads: false } })
    expect(head(html)).not.toContain('lead-status')
    expect(head(html)).not.toContain('href="tel:')
    expect(bar(html)).toMatch(/<button class="btn log-call" disabled="">Log call/)
  })

  it('lead without phone: no header link, Call disabled', () => {
    const html = renderPage({ phone: true, record: { ...LEAD, phone: '' } })
    expect(head(html)).not.toContain('lead-tel')
    expect(bar(html)).toMatch(/<button title="No phone number on this lead" type="button" class="btn ds-btn" disabled="">/)
  })

  it('deal on phone: no tel link / Log call, but More and status header still present', () => {
    const html = renderPage({ phone: true, config: DEAL_CONFIG, record: { id: 'D-1', customer: 'Asha', stage: 'Negotiation', phone: '9876543210', value: 1 } })
    expect(head(html)).not.toContain('lead-tel')
    expect(labels(bar(html))).not.toContain('Log call')
    expect(labels(bar(html))).toContain('More')
  })
})

describe('A6: desktop (>600px or no matchMedia) header keeps one primary action', () => {
  it.each([[false], [null]])('matchMedia=%s: Log call, Schedule visit, Call, WhatsApp, More; status select once; the rest sit in More', phone => {
    const html = renderPage({ phone, onDelete: () => undefined, convert: { units: [], onBook: () => undefined } })
    const items = labels(bar(html))
    for (const label of ['Log call', 'Schedule visit', 'Call', 'WhatsApp', 'More']) expect(items).toContain(label)
    for (const label of ['Convert to deal', 'Add task', 'Send template', 'Edit', 'Archive lead']) expect(items).not.toContain(label)
    expect(bar(html)).toContain('class="inline-sel"')
    expect((bar(html).match(/class="btn pri/g) ?? []).length).toBe(1)
    expect(html).not.toContain('lead-tel')
    expect(html).not.toContain('lead-status')
  })
})

// The menu only renders after a tap; SSR cannot open it, so its contents are checked in source.
describe('A: More menu contents and gating (source contract)', () => {
  const menu = pageSource.slice(pageSource.indexOf('role="menu"'), pageSource.indexOf('</div>}', pageSource.indexOf('role="menu"')))
  const items = menu.split('\n').filter(line => line.includes('role="menuitem"'))
    .map(line => line.trim().match(/^\{(.*?) && <button .*\}\}>([^<]+)<\/button>\}$/)!)
    .map(m => ({ gate: m[1].trim(), label: m[2] }))

  it('order: Schedule visit, Add task, Send template, Convert to deal, Edit, Email, Archive lead (last)', () => {
    expect(items.map(item => item.label)).toEqual(['Schedule visit', 'Add task', 'Send template', 'Convert to deal', 'Edit', 'Email', 'Merge with another lead', 'Archive lead'])
  })
  it('gates match desktop: schedule by canSchedule, template/edit by lead && edit, convert by convert, archive by onArchive', () => {
    const gate = Object.fromEntries(items.map(item => [item.label, item.gate]))
    expect(gate['Schedule visit']).toBe('phoneView && canSchedule') // desktop has it as a visible button
    expect(gate['Add task']).toBe('canSchedule')
    expect(gate['Send template']).toBe('lead && edit')
    expect(gate['Convert to deal']).toBe('convert')
    expect(gate['Edit']).toBe('lead && edit')
    expect(gate['Archive lead']).toBe('onArchive')
  })
  it('Email only when the record has a non-blank email', () => {
    expect(items.find(item => item.label === 'Email')?.gate).toMatch(/String\(record\.email \?\? ''\)\.trim\(\)/)
  })
  it('Archive keeps the confirm step (opens the deleting dialog, never archives directly)', () => {
    expect(menu).toMatch(/setDeleting\(true\) \}\}>Archive lead/)
    expect(menu).not.toMatch(/onArchive\(\)/)
  })
  it('each item closes the menu', () => {
    expect((menu.match(/setMore\(false\)/g) ?? []).length).toBe(items.length)
  })
})

describe('A: Log call outcomes are toggle buttons', () => {
  it('one button per active admin call outcome with aria-pressed, no <select>', () => {
    const block = pageSource.slice(pageSource.indexOf('title="Log call"'), pageSource.indexOf('Note (optional)'))
    expect(block).toContain('outcomes.map(item => <button type="button"')
    expect(block).toContain('aria-pressed={outcome === item.label}')
    expect(block).not.toContain('<select')
    expect(QUICK_CALL_OUTCOMES.length).toBeGreaterThan(1)
  })
})
