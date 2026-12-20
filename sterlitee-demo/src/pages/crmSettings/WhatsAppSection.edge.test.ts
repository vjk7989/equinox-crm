import { createElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_WHATSAPP, sanitizeWhatsApp, type WhatsAppSettings } from '../../../functions/src/waSettings'
import { DEFAULT_CRM_SETTINGS, type CrmSettings } from '../../crm/crmSettings'

type FrameProps = { title: string; hint?: string; dirty: boolean; errors: string[]; onSave: () => void; onReset: () => void; children: ReactNode }
const state = vi.hoisted(() => ({ draft: null as unknown, setDraft: (() => undefined) as (next: unknown) => void, dirty: true, frame: null as unknown }))

vi.mock('firebase/firestore', () => ({ doc: vi.fn(), getDoc: vi.fn(() => Promise.resolve({ data: () => ({ verifyToken: 'super-secret-verify-token' }) })) }))
vi.mock('../../firebase', () => ({ db: {} }))
// The section's draft and frame are swapped for probes so Save/Reset can be called directly.
vi.mock('./section', () => ({
  useDraft: (saved: unknown) => ({ draft: state.draft ?? saved, setDraft: (next: unknown) => state.setDraft(next), dirty: state.dirty }),
  SectionFrame: (props: FrameProps) => { state.frame = props; return createElement('div', { 'data-hint': props.hint }, props.children) },
}))

const { WhatsAppSection, keywordList, problems } = await import('./WhatsAppSection')

const WEBHOOK_URL = 'https://asia-south1-regal-park-crm.cloudfunctions.net/waWebhook'
const CONNECTED: WhatsAppSettings = { ...DEFAULT_WHATSAPP, wabaId: '123456789012345' }
const settingsWith = (whatsapp: WhatsAppSettings): CrmSettings => ({ ...DEFAULT_CRM_SETTINGS, whatsapp })
const frame = () => state.frame as FrameProps
const withDraft = (changes: Partial<WhatsAppSettings>): WhatsAppSettings => ({ ...DEFAULT_WHATSAPP, ...changes })

function mount(options: { canManageMarketing?: boolean; draft?: WhatsAppSettings; saved?: WhatsAppSettings } = {}) {
  const save = vi.fn()
  const notify = vi.fn()
  state.draft = options.draft ?? null
  const saved = options.saved ?? CONNECTED
  const props: Record<string, unknown> = { settings: settingsWith(saved), save, notify, roles: [] }
  if (options.canManageMarketing !== undefined) props.canManageMarketing = options.canManageMarketing
  const html = renderToStaticMarkup(createElement(WhatsAppSection, props as never))
  const savedWhatsApp = () => {
    expect(save).toHaveBeenCalledTimes(1)
    const change = save.mock.calls[0][0] as (current: CrmSettings) => CrmSettings
    return change(settingsWith(saved)).whatsapp
  }
  return { html, save, notify, savedWhatsApp }
}

beforeEach(() => {
  state.draft = null
  state.dirty = true
  state.frame = null
  state.setDraft = vi.fn()
})

describe('AC: edits every crm_settings.whatsapp field', () => {
  it('renders an editable control for each field', () => {
    const { html } = mount({ canManageMarketing: true })
    for (const text of ['Send WhatsApp messages', 'Do not send during quiet hours', 'value="21:00"', 'value="09:00"', 'Applies to', 'value="automated"', 'value="all"',
      'value="200"', 'value="2"', 'value="10"', 'Marketing only to leads who opted in', 'value="STOP, UNSUBSCRIBE, BAND KARO"', 'value="START"',
      'Reply after opt-out', 'Create a lead for unknown numbers', 'Source', 'Project', 'Starting status']) expect(html).toContain(text)
    expect(html).toContain(DEFAULT_WHATSAPP.optOutReply)
  })

  it('saves a change to every editable field', () => {
    const draft: WhatsAppSettings = {
      enabled: true,
      wabaId: CONNECTED.wabaId,
      appId: '1234567890',
      cpRule: 'block',
      quietHours: { enabled: false, start: '22:30', end: '07:15', appliesTo: 'all' },
      limits: { dailyRecipientCap: 750, perLeadMarketingPerWeek: 0, minGapSeconds: 3600 },
      optInRequiredForMarketing: false,
      optOutKeywords: ['RUKO'],
      optInKeywords: ['HAAN', 'YES'],
      optOutReply: 'Done. Reply HAAN to come back.',
      inbound: { createLeadsFromUnknown: false, source: 'Walk-in', project: 'Another Project', status: 'fresh' },
    }
    const { savedWhatsApp, notify } = mount({ canManageMarketing: true, draft })
    frame().onSave()
    expect(savedWhatsApp()).toEqual(draft)
    expect(notify).toHaveBeenCalledWith('Saved')
  })

  it('offers the current inbound project, source and status even when they are no longer in the lists', () => {
    const draft = withDraft({ wabaId: CONNECTED.wabaId, inbound: { createLeadsFromUnknown: true, source: 'Retired Source', project: 'Old Project', status: 'legacy-status' } })
    const { html } = mount({ canManageMarketing: true, draft })
    expect(html).toContain('value="Retired Source"')
    expect(html).toContain('value="Old Project"')
    expect(html).toContain('value="legacy-status"')
  })
})

describe('AC: wabaId is shown, not editable, and kept on save', () => {
  it('shows the id in a read-only input', () => {
    const { html } = mount({ canManageMarketing: true })
    expect(html).toMatch(/<input readonly="" aria-label="WhatsApp business account ID" value="123456789012345"\/>/)
  })

  it('shows Not connected when there is no id', () => {
    expect(mount({ canManageMarketing: true, saved: DEFAULT_WHATSAPP }).html).toContain('value="Not connected"')
  })

  it('ignores a tampered draft wabaId and keeps the stored one', () => {
    const { savedWhatsApp } = mount({ canManageMarketing: true, draft: { ...CONNECTED, wabaId: '999' } })
    frame().onSave()
    expect(savedWhatsApp().wabaId).toBe(CONNECTED.wabaId)
  })

  it('keeps the stored id after Reset to defaults blanked it in the draft', () => {
    const { savedWhatsApp } = mount({ canManageMarketing: true, draft: DEFAULT_WHATSAPP })
    frame().onSave()
    expect(savedWhatsApp().wabaId).toBe(CONNECTED.wabaId)
  })
})

describe('AC: secrets are never shown, the webhook URL is', () => {
  it('shows the webhook URL', () => {
    const { html } = mount({ canManageMarketing: true })
    expect(html).toContain(`value="${WEBHOOK_URL}"`)
    expect(html).toContain('aria-label="WhatsApp webhook URL"')
  })

  it('names where the secrets live without printing any value', () => {
    for (const canManageMarketing of [true, false]) {
      const { html } = mount({ canManageMarketing })
      expect(html).not.toContain('super-secret-verify-token')
      expect(html).toContain('WA_TOKEN')
      expect(html).toContain('WA_PHONE_NUMBER_ID')
      expect(html).not.toMatch(/type="password"/)
    }
  })
})

describe('AC: only admin and marketing roles can edit', () => {
  it.each([[false], [undefined]])('canManageMarketing=%s renders read-only and Save does nothing', canManageMarketing => {
    const { html, save, notify } = mount({ canManageMarketing, draft: withDraft({ enabled: true }) })
    expect(html).toMatch(/<fieldset disabled=""/)
    expect(frame().hint).toMatch(/^Read only/)
    expect(frame().dirty).toBe(false)
    frame().onSave()
    frame().onReset()
    expect(save).not.toHaveBeenCalled()
    expect(notify).not.toHaveBeenCalled()
    expect(state.setDraft).not.toHaveBeenCalled()
  })

  it('a manager can reset and save', () => {
    const { save } = mount({ canManageMarketing: true })
    expect(frame().dirty).toBe(true)
    frame().onReset()
    expect(state.setDraft).toHaveBeenCalledWith(DEFAULT_WHATSAPP)
    frame().onSave()
    expect(save).toHaveBeenCalledTimes(1)
  })
})

describe('AC: validation blocks a bad save', () => {
  it('hands the problems to the frame, which disables Save', async () => {
    mount({ canManageMarketing: true, draft: withDraft({ limits: { ...DEFAULT_WHATSAPP.limits, dailyRecipientCap: -1 } }) })
    expect(frame().errors).toEqual(['Daily cap must be between 0 and 100000.'])
    const actual = await vi.importActual<typeof import('./section')>('./section')
    const html = renderToStaticMarkup(createElement(actual.SectionFrame, { title: 'WhatsApp', dirty: true, errors: frame().errors, onSave: () => undefined, onReset: () => undefined, children: null }))
    expect(html).toMatch(/<button class="btn pri" disabled="">Save<\/button>/)
  })
})

describe('quiet hours', () => {
  it('accepts a window that wraps past midnight', () => {
    expect(problems(withDraft({ quietHours: { ...DEFAULT_WHATSAPP.quietHours, start: '21:00', end: '09:00' } }))).toEqual([])
  })

  it('flags an empty start or end only while quiet hours are on', () => {
    expect(problems(withDraft({ quietHours: { ...DEFAULT_WHATSAPP.quietHours, start: '' } }))).toEqual(['Set both quiet hour times.'])
    expect(problems(withDraft({ quietHours: { ...DEFAULT_WHATSAPP.quietHours, end: '' } }))).toEqual(['Set both quiet hour times.'])
    expect(problems(withDraft({ quietHours: { ...DEFAULT_WHATSAPP.quietHours, enabled: false, start: '', end: '' } }))).toEqual([])
  })

  it('sanitize replaces an invalid time with the default', () => {
    const clean = sanitizeWhatsApp(withDraft({ quietHours: { enabled: true, start: '25:00', end: '9:00', appliesTo: 'all' } }))
    expect(clean.quietHours).toEqual({ enabled: true, start: '21:00', end: '09:00', appliesTo: 'all' })
    expect(sanitizeWhatsApp(withDraft({ quietHours: { enabled: true, start: '23:59', end: '00:00', appliesTo: 'automated' } })).quietHours.start).toBe('23:59')
  })

  // BUG: problems() only checks for blanks, so "25:00" passes validation and sanitize silently swaps in 21:00 on save.
  it('flags a malformed time such as 25:00', () => {
    expect(problems(withDraft({ quietHours: { ...DEFAULT_WHATSAPP.quietHours, start: '25:00' } }))).toContain('Set both quiet hour times.')
  })

  // BUG: quietUntil (functions/src/waSend.ts) treats start === end as no quiet hours, yet the box stays ticked and saves.
  it('flags quiet hours where start equals end', () => {
    expect(problems(withDraft({ quietHours: { ...DEFAULT_WHATSAPP.quietHours, start: '10:00', end: '10:00' } })).length).toBeGreaterThan(0)
  })
})

describe('limits', () => {
  const capProblems = (dailyRecipientCap: number) => problems(withDraft({ limits: { ...DEFAULT_WHATSAPP.limits, dailyRecipientCap } }))
  const weekProblems = (perLeadMarketingPerWeek: number) => problems(withDraft({ limits: { ...DEFAULT_WHATSAPP.limits, perLeadMarketingPerWeek } }))
  const gapProblems = (minGapSeconds: number) => problems(withDraft({ limits: { ...DEFAULT_WHATSAPP.limits, minGapSeconds } }))

  it.each([-1, -100000, -0.6, 100001, 1e12, NaN, Infinity, -Infinity])('flags a daily cap of %s', cap => {
    expect(capProblems(cap)).toEqual(['Daily cap must be between 0 and 100000.'])
  })

  it.each([0, 0.4, 0.5, 1, 1.5, 100000])('accepts a daily cap of %s', cap => {
    expect(capProblems(cap)).toEqual([])
  })

  it('checks both sides of the weekly and gap limits', () => {
    expect(weekProblems(-1)).toHaveLength(1)
    expect(weekProblems(0)).toEqual([])
    expect(weekProblems(14)).toEqual([])
    expect(weekProblems(15)).toHaveLength(1)
    expect(weekProblems(NaN)).toHaveLength(1)
    expect(gapProblems(5)).toHaveLength(1)
    expect(gapProblems(6)).toEqual([])
    expect(gapProblems(3600)).toEqual([])
    expect(gapProblems(3601)).toHaveLength(1)
  })

  it('sanitize rounds decimals and clamps the rest', () => {
    const clean = sanitizeWhatsApp(withDraft({ limits: { dailyRecipientCap: 1.5, perLeadMarketingPerWeek: 99, minGapSeconds: -4 } }))
    expect(clean.limits).toEqual({ dailyRecipientCap: 2, perLeadMarketingPerWeek: 14, minGapSeconds: 6 })
    expect(sanitizeWhatsApp(withDraft({ limits: { dailyRecipientCap: NaN, perLeadMarketingPerWeek: 2, minGapSeconds: 10 } })).limits.dailyRecipientCap).toBe(200)
  })

  it('reports every broken limit at once', () => {
    expect(problems(withDraft({ optOutKeywords: [], limits: { dailyRecipientCap: -1, perLeadMarketingPerWeek: 1.5e3, minGapSeconds: NaN } }))).toHaveLength(4)
  })
})

describe('keywords', () => {
  it('upper-cases, trims and de-duplicates mixed case', () => {
    expect(keywordList('Stop,STOP, stop ,sToP')).toEqual(['STOP'])
  })

  it('drops blanks from commas and new lines', () => {
    expect(keywordList(' , ,\n\n,')).toEqual([])
    expect(keywordList('')).toEqual([])
    expect(keywordList('band karo\r\nruko')).toEqual(['BAND KARO', 'RUKO'])
  })

  it('caps each word at 40 characters and the list at 20', () => {
    expect(keywordList('x'.repeat(50))).toEqual(['X'.repeat(40)])
    expect(keywordList(Array.from({ length: 25 }, (_, index) => `w${index}`).join(','))).toHaveLength(20)
  })

  it('an all-blank opt-out list blocks the save', () => {
    expect(problems(withDraft({ optOutKeywords: keywordList(' , ') }))).toEqual(['Add at least one opt-out keyword.'])
  })

  // BUG: nothing stops STOP being both an opt-out and an opt-in word, so one reply flips consent both ways.
  it('flags a word that is in both the opt-out and opt-in lists', () => {
    expect(problems(withDraft({ optOutKeywords: ['STOP'], optInKeywords: ['START', 'STOP'] })).length).toBeGreaterThan(0)
  })
})

describe('sanitize round trip', () => {
  it('is stable for a full, valid value', () => {
    expect(sanitizeWhatsApp(sanitizeWhatsApp(CONNECTED))).toEqual(CONNECTED)
  })

  it('falls back field by field for junk', () => {
    expect(sanitizeWhatsApp(null)).toEqual(DEFAULT_WHATSAPP)
    expect(sanitizeWhatsApp({ optOutReply: '   ', inbound: { source: '' } }).optOutReply).toBe(DEFAULT_WHATSAPP.optOutReply)
    expect(sanitizeWhatsApp({ optOutReply: 'r'.repeat(400) }).optOutReply).toHaveLength(300)
  })

  // BUG (forward-compat): sanitizeWhatsApp rebuilds a fixed shape, so a field added by a newer server is wiped on save.
  it('keeps an unknown future field through Save', () => {
    const future = { ...CONNECTED, templateMode: 'strict', limits: { ...CONNECTED.limits, perHour: 50 } } as WhatsAppSettings
    const { savedWhatsApp } = mount({ canManageMarketing: true, draft: future, saved: future })
    frame().onSave()
    expect(savedWhatsApp()).toMatchObject({ templateMode: 'strict', limits: { perHour: 50 } })
  })
})

describe('C5 App ID and channel partner rule', () => {
  it('shows the App ID and the CP rule with one-line help', () => {
    const html = mount({ canManageMarketing: true }).html
    expect(html).toContain('Meta App ID')
    expect(html).toContain('Utility only (default)')
    expect(html).toContain('service messages only')
  })
})
