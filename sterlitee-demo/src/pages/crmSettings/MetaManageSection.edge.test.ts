import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_META_MANAGE, type MetaManageSettings } from '../../../functions/src/metaManageSettings'
import { DEFAULT_CRM_SETTINGS, type CrmSettings } from '../../crm/crmSettings'

type FrameProps = { title: string; hint?: string; dirty: boolean; errors: string[]; onSave: () => void; onReset: () => void; children: ReactNode }
const callable = vi.hoisted(() => ({ run: undefined as unknown as ReturnType<typeof vi.fn>, name: '' }))
const state = vi.hoisted(() => ({ draft: null as unknown, setDraft: (() => undefined) as (next: unknown) => void, dirty: true, frame: null as unknown }))

vi.mock('../../firebase', () => ({ functions: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => { callable.name = name; return callable.run } }))

// The section's draft and frame are swapped for probes so Save/Reset can be called directly.
vi.mock('./section', () => ({
  useDraft: (saved: unknown) => ({ draft: state.draft ?? saved, setDraft: (next: unknown) => state.setDraft(next), dirty: state.dirty }),
  SectionFrame: (props: FrameProps) => { state.frame = props; return createElement('div', { 'data-hint': props.hint }, props.children) },
}))

const { MetaManageSection, problems } = await import('./MetaManageSection')

const D = DEFAULT_META_MANAGE
const SAVED: MetaManageSettings = {
  ...D,
  guardrails: { ...D.guardrails, approvalAbovePct: 15, allowedRoles: ['marketing'] },
  alerts: { ...D.alerts, dailySpendCap: 2500, notifyEmails: ['boss@sterlitee.com'] },
}
const CRAFTED_GUARDRAILS = { approvalAbovePct: 1000, approvalAboveRupees: 10_000_000, hardMaxDailyBudget: 10_000_000, publishAlwaysNeedsApproval: false, allowedRoles: ['sales'] }
const CRAFTED_ALERTS = { ...D.alerts, enabled: false, notifyRoles: [], notifyEmails: [] }
const settingsWith = (metaManage: MetaManageSettings): CrmSettings => ({ ...DEFAULT_CRM_SETTINGS, metaManage })
const frame = () => state.frame as FrameProps
const withDraft = (changes: { [K in keyof MetaManageSettings]?: Partial<MetaManageSettings[K]> }): MetaManageSettings => ({
  forms: { ...D.forms, ...changes.forms },
  campaign: { ...D.campaign, ...changes.campaign },
  guardrails: { ...D.guardrails, ...changes.guardrails },
  alerts: { ...D.alerts, ...changes.alerts },
})
const at = (lat: number | null, lng: number | null) => withDraft({ campaign: { location: { lat, lng, label: '' } } })

function mount(options: { isAdmin?: boolean; canManageMarketing?: boolean; draft?: MetaManageSettings; saved?: MetaManageSettings } = {}) {
  const save = vi.fn()
  const notify = vi.fn()
  state.draft = options.draft ?? null
  const saved = options.saved ?? SAVED
  const props: Record<string, unknown> = { settings: settingsWith(saved), save, notify, roles: [] }
  if (options.isAdmin !== undefined) props.isAdmin = options.isAdmin
  if (options.canManageMarketing !== undefined) props.canManageMarketing = options.canManageMarketing
  const html = renderToStaticMarkup(createElement(MetaManageSection, props as never))
  const savedMeta = (current: MetaManageSettings = saved) => {
    expect(save).toHaveBeenCalledTimes(1)
    const change = save.mock.calls[0][0] as (current: CrmSettings) => CrmSettings
    return change(settingsWith(current)).metaManage
  }
  return { html, save, notify, savedMeta }
}

// Fieldsets render in order: forms + campaign first, guardrails + alerts second.
const fieldsets = (html: string) => [...html.matchAll(/<fieldset([^>]*)>/g)].map(match => match[1].includes('disabled'))

beforeEach(() => {
  state.draft = null
  state.dirty = true
  state.frame = null
  state.setDraft = vi.fn()
  callable.run = vi.fn(() => Promise.resolve({ data: { saved: true } }))
})

describe('AC: who can edit what', () => {
  it('admin can edit everything', () => {
    const { html } = mount({ isAdmin: true })
    expect(fieldsets(html)).toEqual([false, false])
    expect(frame().dirty).toBe(true)
    expect(html).not.toContain('Only admins can change guardrails')
  })

  it('a marketing user can edit forms and campaign, but not guardrails or alerts', () => {
    const { html } = mount({ canManageMarketing: true })
    expect(fieldsets(html)).toEqual([false, true])
    expect(html).toContain('Only admins can change guardrails')
    expect(frame().hint).not.toContain('Read only')
  })

  it('no marketing access: read-only, never dirty, and Save/Reset do nothing', () => {
    const { html, save, notify } = mount({ draft: withDraft({ forms: { privacyLinkText: 'Changed' } }) })
    expect(fieldsets(html)).toEqual([true, true])
    expect(frame().hint).toContain('Read only')
    expect(frame().dirty).toBe(false)
    frame().onSave()
    frame().onReset()
    expect(save).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    expect(state.setDraft).not.toHaveBeenCalled()
  })

  it('isAdmin and canManageMarketing both false explicitly is also read-only', () => {
    const { html } = mount({ isAdmin: false, canManageMarketing: false })
    expect(fieldsets(html)).toEqual([true, true])
  })
})

describe('AC: a non-admin saves through the server and sends only forms and campaign', () => {
  const flush = () => new Promise(resolve => setTimeout(resolve, 0))

  it('a crafted draft sends sanitized forms and campaign only, never guardrails or alerts, and never writes the settings doc', async () => {
    const draft: MetaManageSettings = { ...SAVED, forms: { ...SAVED.forms, privacyLinkText: 'Our policy' }, guardrails: CRAFTED_GUARDRAILS, alerts: CRAFTED_ALERTS }
    const { save, notify } = mount({ canManageMarketing: true, draft })
    frame().onSave()
    await flush()
    expect(save).not.toHaveBeenCalled()
    expect(callable.name).toBe('metaManageSave')
    const sent = callable.run.mock.calls[0][0] as Record<string, unknown>
    expect(Object.keys(sent)).toEqual(['forms', 'campaign'])
    expect((sent.forms as MetaManageSettings['forms']).privacyLinkText).toBe('Our policy')
    expect(notify).toHaveBeenCalledWith('Saved')
  })

  it('the sent payload is sanitized (bad https link falls back)', () => {
    const draft = { ...SAVED, forms: { ...SAVED.forms, privacyUrl: 'javascript:alert(1)' } }
    mount({ canManageMarketing: true, draft })
    frame().onSave()
    expect((callable.run.mock.calls[0][0] as { forms: MetaManageSettings['forms'] }).forms.privacyUrl).toBe(D.forms.privacyUrl)
  })

  it('a failed save shows the server message and does not say Saved', async () => {
    callable.run = vi.fn(() => Promise.reject(new Error('Not permitted')))
    const { notify } = mount({ canManageMarketing: true })
    frame().onSave()
    await flush()
    expect(notify).toHaveBeenCalledWith('Not permitted')
    expect(notify).not.toHaveBeenCalledWith('Saved')
  })
})

describe('AC: admin save and reset', () => {
  it('admin saves guardrails and alerts changes, including turning publish approval off', () => {
    const draft = { ...SAVED, guardrails: { ...SAVED.guardrails, approvalAbovePct: 40, publishAlwaysNeedsApproval: false }, alerts: { ...SAVED.alerts, dailySpendCap: 5000 } }
    const { savedMeta } = mount({ isAdmin: true, draft })
    frame().onSave()
    const out = savedMeta()
    expect(out.guardrails).toMatchObject({ approvalAbovePct: 40, publishAlwaysNeedsApproval: false })
    expect(out.alerts.dailySpendCap).toBe(5000)
  })

  it('admin reset puts back the built-in defaults, guardrails included', () => {
    mount({ isAdmin: true })
    frame().onReset()
    expect(state.setDraft).toHaveBeenCalledWith(D)
  })

  it('a non-admin reset resets forms and campaign but keeps the saved guardrails and alerts', () => {
    mount({ canManageMarketing: true })
    frame().onReset()
    const next = vi.mocked(state.setDraft).mock.calls[0][0] as MetaManageSettings
    expect(next.forms).toEqual(D.forms)
    expect(next.campaign).toEqual(D.campaign)
    expect(next.guardrails).toEqual(SAVED.guardrails)
    expect(next.alerts).toEqual(SAVED.alerts)
  })

  it('a non-admin reset with a crafted draft still restores the saved guardrails and alerts', () => {
    mount({ canManageMarketing: true, draft: { ...SAVED, guardrails: CRAFTED_GUARDRAILS, alerts: CRAFTED_ALERTS } })
    frame().onReset()
    const next = vi.mocked(state.setDraft).mock.calls[0][0] as MetaManageSettings
    expect(next.guardrails).toEqual(SAVED.guardrails)
    expect(next.alerts).toEqual(SAVED.alerts)
  })
})

describe('AC: problems()', () => {
  it('the defaults have no problems', () => {
    expect(problems(D)).toEqual([])
  })

  it('flags a non-https privacy or thank-you link', () => {
    for (const bad of ['http://a.com', 'javascript:alert(1)', 'https://a b.com', '', 'a.com'])
      expect(problems(withDraft({ forms: { privacyUrl: bad } })).join()).toContain('Privacy policy link')
    expect(problems(withDraft({ forms: { thankYou: { ...D.forms.thankYou, websiteUrl: 'http://a.com' } } })).join()).toContain('Thank-you website link')
  })

  it('accepts an upper-case HTTPS:// link and (behaviour) a link with user:pass@', () => {
    expect(problems(withDraft({ forms: { privacyUrl: 'HTTPS://A.COM/P' } }))).toEqual([])
    expect(problems(withDraft({ forms: { privacyUrl: 'https://user:pass@a.com/p' } }))).toEqual([])
  })

  it('flags lat without lng and lng without lat', () => {
    expect(problems(at(12.9, null)).join()).toContain('Set both latitude and longitude')
    expect(problems(at(null, 77.5)).join()).toContain('Set both latitude and longitude')
    expect(problems(at(null, null))).toEqual([])
  })

  it('lat and lng of 0 are valid, not empty', () => {
    expect(problems(at(0, 0))).toEqual([])
    expect(problems(at(0, 77.5))).toEqual([])
    expect(problems(at(12.9, 0))).toEqual([])
  })

  it('flags lat/lng out of range on both sides, and NaN', () => {
    expect(problems(at(90, 180))).toEqual([])
    expect(problems(at(-90, -180))).toEqual([])
    expect(problems(at(90.01, 0)).join()).toContain('Latitude')
    expect(problems(at(-90.01, 0)).join()).toContain('Latitude')
    expect(problems(at(0, 180.01)).join()).toContain('Longitude')
    expect(problems(at(0, -180.01)).join()).toContain('Longitude')
    expect(problems(at(NaN, 0)).join()).toContain('Latitude')
  })

  it('flags radius outside 1 to 80, and NaN', () => {
    const radius = (radiusKm: number) => problems(withDraft({ campaign: { radiusKm, minRadiusKmHousing: 1 } })).join()
    expect(radius(1)).toBe('')
    expect(radius(80)).toBe('')
    for (const bad of [0, 0.99, 80.01, NaN]) expect(radius(bad)).toContain('Radius must be 1 to 80')
  })

  it('flags a default budget above the hard maximum (equal is fine)', () => {
    expect(problems(withDraft({ campaign: { defaultDailyBudget: 10_000 } }))).toEqual([])
    expect(problems(withDraft({ campaign: { defaultDailyBudget: 10_001 } })).join()).toContain('above the hard maximum')
  })

  it('flags a negative or empty (NaN) default budget', () => {
    expect(problems(withDraft({ campaign: { defaultDailyBudget: 0 } }))).toEqual([])
    expect(problems(withDraft({ campaign: { defaultDailyBudget: -1 } })).join()).toContain('Default daily budget must be 0 or more')
    expect(problems(withDraft({ campaign: { defaultDailyBudget: NaN } })).join()).toContain('Default daily budget must be 0 or more')
  })

  it('flags a CTA that is not allowed; an empty allowed list skips the check', () => {
    expect(problems(withDraft({ campaign: { defaultCta: 'CALL_NOW' } })).join()).toContain('Default button')
    expect(problems(withDraft({ campaign: { allowedCtas: [], defaultCta: 'CALL_NOW' } }))).toEqual([])
  })

  it('flags negative or empty guardrail numbers; 0 is fine', () => {
    expect(problems(withDraft({ guardrails: { approvalAbovePct: 0, approvalAboveRupees: 0, hardMaxDailyBudget: 0 }, campaign: { defaultDailyBudget: 0 } }))).toEqual([])
    const out = problems(withDraft({ guardrails: { approvalAbovePct: -1, approvalAboveRupees: -1, hardMaxDailyBudget: NaN } })).join()
    for (const label of ['Approval percentage', 'Approval amount', 'Hard maximum daily budget']) expect(out).toContain(`${label} must be 0 or more`)
  })

  it('flags alerts on with a cap of 0 (or empty); alerts off with 0 is fine; a cap of 1 is fine', () => {
    expect(problems(withDraft({ alerts: { enabled: true, dailySpendCap: 0 } })).join()).toContain('daily spend limit above 0')
    expect(problems(withDraft({ alerts: { enabled: true, dailySpendCap: NaN } })).join()).toContain('daily spend limit above 0')
    expect(problems(withDraft({ alerts: { enabled: false, dailySpendCap: 0 } }))).toEqual([])
    expect(problems(withDraft({ alerts: { enabled: true, dailySpendCap: 1 } }))).toEqual([])
  })

  it('flags baseline days outside 1 to 30', () => {
    const days = (cplBaselineDays: number) => problems(withDraft({ alerts: { cplBaselineDays } })).join()
    expect(days(1)).toBe('')
    expect(days(30)).toBe('')
    for (const bad of [0, 31, NaN]) expect(days(bad)).toContain('baseline must be 1 to 30')
  })

  it('flags a bad email', () => {
    expect(problems(withDraft({ alerts: { notifyEmails: ['ok@x.com', 'not-an-email'] } })).join()).toContain('"not-an-email" is not a valid email')
    expect(problems(withDraft({ alerts: { notifyEmails: ['a b@x.com'] } })).join()).toContain('is not a valid email')
    expect(problems(withDraft({ alerts: { notifyEmails: ['ok@x.com'] } }))).toEqual([])
  })

  it('behaviour: a hard maximum below the approval amount is not flagged', () => {
    expect(problems(withDraft({ guardrails: { approvalAboveRupees: 5000, hardMaxDailyBudget: 3000 }, campaign: { defaultDailyBudget: 1000 } }))).toEqual([])
  })

  it('flags a radius below the housing minimum when HOUSING is a special ad category', () => {
    expect(problems(withDraft({ campaign: { radiusKm: 10, minRadiusKmHousing: 25 } })).length).toBeGreaterThan(0)
  })

  it('flags a housing minimum radius outside 1 to 80', () => {
    expect(problems(withDraft({ campaign: { minRadiusKmHousing: 0 } })).length).toBeGreaterThan(0)
  })

  it('flags an approval percentage above 1000', () => {
    expect(problems(withDraft({ guardrails: { approvalAbovePct: 1001 } })).length).toBeGreaterThan(0)
  })

  it('flags negative alert numbers', () => {
    expect(problems(withDraft({ alerts: { cplJumpPct: -1 } })).length).toBeGreaterThan(0)
    expect(problems(withDraft({ alerts: { minLeadsForCpl: -1 } })).length).toBeGreaterThan(0)
    expect(problems(withDraft({ alerts: { enabled: false, dailySpendCap: -1 } })).length).toBeGreaterThan(0)
  })
})
