import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APPROVALS, sanitizeApprovals, type ApprovalSettings } from '../../../functions/src/crm/approvalsLib'

// A1.2 edge cases for the approvals settings section. useDraft is replaced so a test can inject an edited draft and
// see what Reset hands back; SectionFrame is the real one, wrapped to capture its onSave/onReset.
const frame = vi.hoisted(() => ({ draft: null as unknown, setDraft: vi.fn(), props: null as null | { onSave: () => void; onReset: () => void; errors: string[]; dirty: boolean } }))
vi.mock('./section', async importOriginal => {
  const real = await importOriginal<typeof import('./section')>()
  return {
    ...real,
    useDraft: (saved: unknown) => ({ draft: frame.draft ?? saved, setDraft: frame.setDraft, dirty: true }),
    SectionFrame: (props: Parameters<typeof real.SectionFrame>[0]) => { frame.props = props; return real.SectionFrame(props) },
  }
})

const { ApprovalsSection, draftErrors, draftOf, settingsOf } = await import('./ApprovalsSection')
type Draft = ReturnType<typeof draftOf>

const roles = [{ id: 'admin', label: 'Admin' }, { id: 'manager', label: 'Sales Manager' }, { id: 'executive', label: 'Sales Executive' }]
const ids = roles.map(role => role.id)
const fresh = () => draftOf(DEFAULT_APPROVALS, ids)
const role = (value: string) => ({ kind: 'role' as const, value })
const person = (value: string) => ({ kind: 'person' as const, value })
const errorsOf = (edit: (draft: Draft) => void) => { const draft = fresh(); edit(draft); return draftErrors(draft) }
const render = (approvals: ApprovalSettings, save: (change: (current: never) => unknown) => void = () => {}, notify = () => {}) =>
  renderToStaticMarkup(createElement(ApprovalsSection, { settings: { approvals } as never, save: save as never, notify, roles }))

beforeEach(() => { frame.draft = null; frame.setDraft.mockClear(); frame.props = null })

describe('bands', () => {
  it('two open-ended bands are refused, also when one is only spaces', () => {
    const errors = errorsOf(draft => { draft.chains.discount = [{ upTo: '', steps: [role('manager')] }, { upTo: '   ', steps: [role('admin')] }] })
    expect(errors).toContain('Discount: only one band can have no upper amount')
  })
  it('a single open-ended band is fine', () => {
    expect(errorsOf(draft => { draft.chains.discount = [{ upTo: '', steps: [role('admin')] }] })).toEqual([])
  })
  it('bands in the wrong order are accepted and saved lowest first', () => {
    const draft = fresh()
    draft.chains.discount = [{ upTo: '', steps: [role('admin')] }, { upTo: '200000', steps: [role('manager')] }, { upTo: '1000', steps: [person('Lead@X.com')] }]
    expect(draftErrors(draft)).toEqual([])
    expect(settingsOf(draft).chains.discount.map(band => band.upTo)).toEqual([1000, 200000, null])
  })
  it('a duplicate band upper is refused, including with spaces', () => {
    expect(errorsOf(draft => { draft.chains.discount = [{ upTo: '5000', steps: [role('manager')] }, { upTo: ' 5000 ', steps: [role('admin')] }] }).join('|')).toContain('same upper amount')
  })
  it('a duplicate band upper written differently (5000 vs 5000.0 vs 5e3) is refused', () => {
    for (const other of ['5000.0', '5e3', '05000']) {
      expect(errorsOf(draft => { draft.chains.discount = [{ upTo: '5000', steps: [role('manager')] }, { upTo: other, steps: [role('admin')] }] }).join('|'), other).toContain('same upper amount')
    }
  })
  it.each(['-1', 'NaN', 'Infinity', 'abc', '1e400'])('upper amount %j is refused', upTo => {
    expect(errorsOf(draft => { draft.chains['restriction-lift'] = [{ upTo, steps: [role('admin')] }] }).join('|')).toContain('Lift villa restriction, band 1: the upper amount must be a number, zero or more')
  })
  it('upper amount 0 is allowed', () => {
    expect(errorsOf(draft => { draft.chains['restriction-lift'] = [{ upTo: '0', steps: [role('manager')] }, { upTo: '', steps: [role('admin')] }] })).toEqual([])
  })
})

describe('steps', () => {
  it.each(['a@b', 'a b@c.com', '@x.com', 'name', 'a@@x.com'])('person step %j is refused as an email', value => {
    expect(errorsOf(draft => { draft.chains.discount = [{ upTo: '', steps: [person(value)] }] }).join('|')).toContain('is not an email address')
  })
  it('a mixed-case email with spaces is accepted and saved lower-case, trimmed', () => {
    const draft = fresh()
    draft.chains['owner-transfer'] = [{ upTo: '', steps: [person('  CFO@Company.COM ')] }]
    expect(draftErrors(draft)).toEqual([])
    expect(settingsOf(draft).chains['owner-transfer']).toEqual([{ upTo: null, steps: [{ kind: 'person', email: 'cfo@company.com' }] }])
  })
  it('a stored role step for a role that no longer exists is visible to the admin', () => {
    const approvals = sanitizeApprovals({ chains: { discount: [{ upTo: null, steps: [{ kind: 'role', role: 'intern' }] }] } })
    const html = render(approvals)
    // Either shown as a choice or reported as an error; never silently shown as "Choose…" while saving "intern".
    expect(html).toContain('intern')
  })
})

describe('discount limits', () => {
  it.each(['-1', 'NaN', '', '  ', 'abc', '1e400'])('limit %j is refused', amount => {
    expect(errorsOf(draft => { draft.limits = [{ role: 'manager', amount, unlimited: false }] })).toEqual(['Discount limit for manager: enter an amount, zero or more'])
  })
  it('limit 0 and a decimal are allowed', () => {
    const draft = fresh()
    draft.limits = [{ role: 'manager', amount: '0', unlimited: false }, { role: 'executive', amount: '999.5', unlimited: false }]
    expect(draftErrors(draft)).toEqual([])
    expect(settingsOf(draft).discountLimits).toMatchObject({ manager: 0, executive: 999.5 })
  })
  it('unlimited ignores a junk amount and saves null', () => {
    const draft = fresh()
    draft.limits = [{ role: 'executive', amount: 'garbage', unlimited: true }]
    expect(draftErrors(draft)).toEqual([])
    expect(settingsOf(draft).discountLimits.executive).toBeNull()
  })
  it('a stored limit for a removed role stays listed, rendered and saved', () => {
    const approvals = sanitizeApprovals({ discountLimits: { Intern: 1500 } })
    const draft = draftOf(approvals, ids)
    expect(draft.limits.find(limit => limit.role === 'intern')).toEqual({ role: 'intern', amount: '1500', unlimited: false })
    expect(render(approvals)).toContain('intern (₹)')
    expect(settingsOf(draft).discountLimits.intern).toBe(1500)
  })
  it('a role on the roles list with no stored limit starts at 0', () => {
    expect(draftOf(DEFAULT_APPROVALS, ['accounts']).limits.find(limit => limit.role === 'accounts')).toEqual({ role: 'accounts', amount: '0', unlimited: false })
  })
  it('a prototype-named role in stored limits does not break the draft', () => {
    const approvals = sanitizeApprovals(JSON.parse('{"discountLimits":{"__proto__":5,"constructor":7}}'))
    expect(() => draftOf(approvals, ids)).not.toThrow()
    expect(draftOf(approvals, ids).limits.some(limit => limit.role === '__proto__')).toBe(false)
  })
})

describe('save and reset', () => {
  it('save keeps the other crm_settings keys and writes sanitized approvals', () => {
    const draft = fresh()
    draft.chains.discount = [{ upTo: '', steps: [person(' Boss@X.com ')] }]
    draft.selfApprove = true
    draft.adminOverride = false
    frame.draft = draft
    let change: ((current: Record<string, unknown>) => Record<string, unknown>) | null = null
    const notify = vi.fn()
    render(DEFAULT_APPROVALS, fn => { change = fn as never }, notify)
    frame.props?.onSave()
    expect(change).not.toBeNull()
    const current = { tags: { lead: ['hot'] }, statuses: ['open'], approvals: DEFAULT_APPROVALS, other: { nested: 1 } }
    const next = change!(current)
    expect(next.tags).toBe(current.tags)
    expect(next.statuses).toBe(current.statuses)
    expect(next.other).toBe(current.other)
    expect(next.approvals).toEqual({ ...DEFAULT_APPROVALS, chains: { ...DEFAULT_APPROVALS.chains, discount: [{ upTo: null, steps: [{ kind: 'person', email: 'boss@x.com' }] }] }, selfApprove: true, adminOverride: false })
    expect(notify).toHaveBeenCalledWith('Saved')
  })
  it('save is disabled while the draft has errors', () => {
    const draft = fresh()
    draft.chains.discount = []
    frame.draft = draft
    const html = render(DEFAULT_APPROVALS)
    expect(frame.props?.errors).toContain('Discount: add at least one approval band')
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Save<\/button>/)
  })
  it('reset puts back the built-in defaults for the current roles, dropping a removed role\'s limit', () => {
    render(sanitizeApprovals({ discountLimits: { intern: 1500 }, selfApprove: true, adminOverride: false }))
    frame.props?.onReset()
    expect(frame.setDraft).toHaveBeenCalledTimes(1)
    const reset = frame.setDraft.mock.calls[0][0] as Draft
    expect(reset).toEqual(fresh())
    expect(reset.limits.map(limit => limit.role)).not.toContain('intern')
    expect(settingsOf(reset)).toEqual(DEFAULT_APPROVALS)
  })
})

describe('HTML renders as text', () => {
  it('an email step and a role label carrying markup are escaped', () => {
    const evil = '<img src=x onerror=alert(1)>@x.com'
    frame.draft = { ...fresh(), chains: { ...fresh().chains, discount: [{ upTo: '', steps: [person(evil)] }] } }
    const html = render(DEFAULT_APPROVALS)
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
  })
  it('a stored limit role with markup is escaped in its label', () => {
    const html = render(sanitizeApprovals({ discountLimits: { '<b>x</b>': 1 } }))
    expect(html).not.toContain('<b>x</b>')
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt; (₹)')
  })
})
