import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Edge cases for lead-form building and the metaAdmin form actions. The admin half runs the real graphClient
// and metaToken over a stubbed fetch, so URL building, token scrubbing and "one attempt" are exercised for real.
type Data = Record<string, unknown>
const state = vi.hoisted(() => ({ docs: new Map<string, Data>(), audit: [] as Data[] }))

vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({}) }))
vi.mock('firebase-functions/params', () => ({ defineSecret: () => ({ value: () => 'unused' }) }))
vi.mock('firebase-functions/v2/https', () => ({
  onCall: (_options: unknown, handler: unknown) => handler,
  HttpsError: class extends Error { constructor(readonly code: string, message: string) { super(message) } },
}))
vi.mock('./hr/auth', () => ({ requireActor: async () => ({ email: 'a@x.com', role: 'admin' }) }))

import { buildFormPayload, copyName, formInputFromGraph, parseFormInput, MAX_QUESTIONS } from './metaFormsLib'
import { DEFAULT_META_MANAGE } from './metaManageSettings'
import { runMetaAdmin } from './metaAdmin'
import { clearPageTokenCache } from './metaToken'

const defaults = DEFAULT_META_MANAGE.forms
const build = (input: object) => buildFormPayload(input as never, defaults)
const fromRaw = (raw: object) => buildFormPayload(parseFormInput(raw), defaults)
const custom = (key: string, extra: Data = {}) => ({ type: 'CUSTOM', key, label: `Q ${key}`, ...extra })

describe('buildFormPayload shape (AC 1)', () => {
  it('returns exactly the documented keys, with locale uppercased and no custom_disclaimer when opt-in is off', () => {
    const body = build({ name: 'F', locale: 'en_gb' })
    expect(Object.keys(body).sort()).toEqual(['locale', 'name', 'privacy_policy', 'questions', 'thank_you_page'])
    expect(body.locale).toBe('EN_GB')
    expect(Object.keys(body.thank_you_page as Data).sort()).toEqual(['body', 'button_text', 'button_type', 'title', 'website_url'])
    expect((body.thank_you_page as Data).button_type).toBe('VIEW_WEBSITE')
    expect(Object.keys(body.privacy_policy as Data).sort()).toEqual(['link_text', 'url'])
  })

  it('opt-in on adds custom_disclaimer with one unchecked-by-default checkbox (AC 2)', () => {
    const body = build({ name: 'F', waOptIn: { enabled: true, text: 'Send me WhatsApp updates', required: false } })
    expect(body.custom_disclaimer).toEqual({
      title: 'Consent',
      body: { text: 'Send me WhatsApp updates' },
      checkboxes: [{ key: 'wa_opt_in', text: 'Send me WhatsApp updates', is_required: false, is_checked_by_default: false }],
    })
  })

  it('opt-in enabled with whitespace-only text is rejected', () => {
    expect(() => build({ name: 'F', waOptIn: { enabled: true, text: '   ' } })).toThrow(/opt-in text is required/)
  })
})

describe('buildFormPayload validation boundaries (AC 3)', () => {
  it('name: 200 characters pass, 201 fail, whitespace-only fails, missing fails', () => {
    expect(build({ name: 'n'.repeat(200) }).name).toHaveLength(200)
    expect(() => build({ name: 'n'.repeat(201) })).toThrow(/at most 200/)
    expect(() => build({ name: '   ' })).toThrow(/name is required/)
    expect(() => build({})).toThrow(/name is required/)
    expect(() => fromRaw({ name: null })).toThrow(/name is required/)
  })

  it('questions: 15 pass, 16 fail', () => {
    const fifteen = ['PHONE', ...Array.from({ length: MAX_QUESTIONS - 1 }, (_, i) => custom(`k${i}`))]
    expect((build({ name: 'F', questions: fifteen }).questions as unknown[]).length).toBe(15)
    expect(() => build({ name: 'F', questions: [...fifteen, custom('k99')] })).toThrow(/at most 15/)
  })

  it('an empty question list fails on PHONE, not silently on defaults', () => {
    expect(() => build({ name: 'F', questions: [] })).toThrow(/phone number/)
  })

  it('a lowercase question type is uppercased', () => {
    expect(build({ name: 'F', questions: ['phone', ' email '] }).questions).toEqual([{ type: 'PHONE' }, { type: 'EMAIL' }])
  })

  it('PHONE given as a CUSTOM key "phone" does not satisfy the PHONE rule', () => {
    expect(() => build({ name: 'F', questions: [custom('phone')] })).toThrow(/phone number/)
  })

  it('duplicate prefill types are caught across case', () => {
    expect(() => build({ name: 'F', questions: ['PHONE', 'phone'] })).toThrow(/Duplicate question type PHONE/)
  })

  it('a question type with illegal characters is rejected', () => {
    expect(() => build({ name: 'F', questions: ['PHONE', 'DATE-OF-BIRTH'] })).toThrow(/not valid/)
    expect(() => build({ name: 'F', questions: ['PHONE', ''] })).toThrow(/not valid/)
  })

  it('an unknown prefill type outside allowedPrefill is rejected before Graph', () => {
    expect(() => build({ name: 'F', questions: ['PHONE', 'FOO_BAR'] })).toThrow()
  })

  it('CUSTOM with no options is a free-text question; 50 options are kept as sent', () => {
    expect(build({ name: 'F', questions: ['PHONE', custom('notes')] }).questions).toEqual([{ type: 'PHONE' }, { type: 'CUSTOM', key: 'notes', label: 'Q notes' }])
    const fifty = Array.from({ length: 50 }, (_, i) => `Option ${i}`)
    const body = build({ name: 'F', questions: ['PHONE', custom('size', { options: fifty })] })
    expect(((body.questions as Data[])[1].options as unknown[]).length).toBe(50)
  })

  it('CUSTOM without a label or with a bad key is rejected', () => {
    expect(() => build({ name: 'F', questions: ['PHONE', { type: 'CUSTOM', key: 'a', label: '  ' }] })).toThrow(/needs a label/)
    expect(() => build({ name: 'F', questions: ['PHONE', { type: 'CUSTOM', label: 'A' }] })).toThrow(/key/)
    expect(() => build({ name: 'F', questions: ['PHONE', { type: 'CUSTOM', key: 'k'.repeat(41), label: 'A' }] })).toThrow(/key/)
  })

  it('an empty option value, or one that slugs to nothing, is rejected', () => {
    expect(() => build({ name: 'F', questions: ['PHONE', custom('a', { options: ['ok', ' '] })] })).toThrow(/empty option/)
    expect(() => build({ name: 'F', questions: ['PHONE', custom('a', { options: ['!!!'] })] })).toThrow(/empty option/)
  })

  it('duplicated option values are rejected', () => {
    expect(() => build({ name: 'F', questions: ['PHONE', custom('a', { options: ['Small', 'small', 'Small'] })] })).toThrow()
  })

  it('a null option from callable data does not become the option "null"', () => {
    const body = fromRaw({ name: 'F', questions: ['PHONE', { type: 'CUSTOM', key: 'a', label: 'A', options: [null, 'Yes'] }] })
    expect(JSON.stringify(body.questions)).not.toContain('"null"')
  })

  it('labels with HTML or emoji pass through unchanged (Meta renders text, the CRM does not escape)', () => {
    const body = build({ name: 'F <b>', questions: ['PHONE', custom('a', { label: '<script>x</script> 🏠 Budget?' })] })
    expect((body.questions as Data[])[1].label).toBe('<script>x</script> 🏠 Budget?')
    expect(body.name).toBe('F <b>')
  })

  it('duplicate custom keys and opt-in key collisions are rejected', () => {
    expect(() => build({ name: 'F', questions: ['PHONE', custom('a'), custom('a')] })).toThrow(/Duplicate question key/)
    expect(() => build({ name: 'F', questions: ['PHONE', custom('wa_opt_in')], waOptIn: { enabled: true } })).toThrow(/already used/)
    // With opt-in off the same key is fine.
    expect(() => build({ name: 'F', questions: ['PHONE', custom('wa_opt_in')], waOptIn: { enabled: false } })).not.toThrow()
  })

  it('privacy and thank-you URLs must be https (http, javascript:, relative and empty fail)', () => {
    for (const url of ['http://a.com', 'javascript:alert(1)', '/privacy', '', '   ']) {
      expect(() => build({ name: 'F', privacyUrl: url })).toThrow(/https/)
      expect(() => build({ name: 'F', thankYou: { websiteUrl: url } })).toThrow(/https/)
    }
    expect(build({ name: 'F', privacyUrl: ' https://a.com/p ' }).privacy_policy).toMatchObject({ url: 'https://a.com/p' })
  })

  it('link_text: 70 characters pass, 71 fail, whitespace-only falls back to the default', () => {
    expect((build({ name: 'F', privacyLinkText: 'l'.repeat(70) }).privacy_policy as Data).link_text).toHaveLength(70)
    expect(() => build({ name: 'F', privacyLinkText: 'l'.repeat(71) })).toThrow(/at most 70/)
    expect((build({ name: 'F', privacyLinkText: '   ' }).privacy_policy as Data).link_text).toBe(defaults.privacyLinkText)
  })

  it('a whitespace-only thank-you title is rejected', () => {
    expect(() => build({ name: 'F', thankYou: { title: ' \t ' } })).toThrow(/title is required/)
    expect(() => fromRaw({ name: 'F', thankYou: { title: '   ' } })).toThrow(/title is required/)
  })
})

describe('locale', () => {
  it('"" falls back to the default; an already-valid lowercase enum is uppercased', () => {
    expect(build({ name: 'F', locale: '' }).locale).toBe(defaults.locale)
    expect(build({ name: 'F', locale: '  ' }).locale).toBe(defaults.locale)
    expect(build({ name: 'F', locale: 'en_us' }).locale).toBe('EN_US')
  })

  // Behaviour: 'xx_YY' has the enum's shape, so it goes to Meta as XX_YY and Meta rejects it (the CRM holds no locale list).
  it('xx_YY is passed as XX_YY', () => {
    expect(build({ name: 'F', locale: 'xx_YY' }).locale).toBe('XX_YY')
  })

  it('"en-us" is normalised to EN_US or rejected', () => {
    let locale = ''
    try {
      locale = String(build({ name: 'F', locale: 'en-us' }).locale)
    } catch {
      return
    }
    expect(locale).toBe('EN_US')
  })

  it('"EN" is rejected as not a locale enum value', () => {
    expect(() => build({ name: 'F', locale: 'EN' })).toThrow()
  })
})

describe('copyName and formInputFromGraph', () => {
  it('copyName on a 200-character name stays at 200 and ends with (copy)', () => {
    const name = copyName('n'.repeat(200))
    expect(name).toHaveLength(200)
    expect(name.endsWith(' (copy)')).toBe(true)
    expect(() => build({ name })).not.toThrow()
    expect(copyName('Short')).toBe('Short (copy)')
  })

  it('a Graph form with no questions gives an input with no questions, so defaults fill in', () => {
    const input = formInputFromGraph({ name: 'Old' })
    expect(input.questions).toBeUndefined()
    expect(build({ ...input, name: 'Old (copy)' }).questions).toEqual(defaults.defaultQuestions.map(type => ({ type })))
  })

  it('a Graph form with http links or junk thank_you_page drops them', () => {
    const input = formInputFromGraph({ privacy_policy_url: 'http://a.com', thank_you_page: { title: '', website_url: 'http://a.com' }, locale: '' })
    expect(input).toEqual({ thankYou: {} })
  })
})

// ---- metaAdmin form actions over the real graph client ----

const TOKEN = 'EAABsbCS1iHgBAKZC+tok/en=ZDZD'
const BASE = 'https://graph.test/v23.0'
type Call = { method: string; path: string; body: unknown; url: URL }
const net = { calls: [] as Call[], routes: new Map<string, { status: number; body: unknown }>() }
const reply = (key: string, status: number, body: unknown) => net.routes.set(key, { status, body })
const writes = () => net.calls.filter(call => call.method === 'POST')

const db = {
  doc: (path: string) => ({
    path,
    get: async () => ({ exists: state.docs.has(path), data: () => state.docs.get(path) }),
    set: async (data: Data) => { state.docs.set(path, { ...(state.docs.get(path) ?? {}), ...data }) },
  }),
  collection: (name: string) => ({ add: async (entry: Data) => { state.audit.push({ collection: name, ...entry }) } }),
}
const run = (data: Data) => runMetaAdmin(db as never, data, TOKEN, BASE, { email: 'a@x.com', role: 'admin' })
const ORIGINAL = {
  name: 'Old form', locale: 'en_US', privacy_policy_url: 'https://a.com/p',
  questions: [{ type: 'PHONE', key: 'phone_number' }, { type: 'FULL_NAME' }],
  thank_you_page: { title: 'T', body: 'B', button_text: 'Go', website_url: 'https://a.com' },
}
const expired = { error: { message: `Error validating access token: Session has expired. access_token=${TOKEN} raw=${TOKEN} enc=${encodeURIComponent(TOKEN)}`, type: 'OAuthException', code: 190 } }

beforeEach(() => {
  state.docs.clear()
  state.audit.length = 0
  net.calls.length = 0
  net.routes.clear()
  clearPageTokenCache()
  state.docs.set('integrations/meta', { pageId: '555' })
  reply('POST /555/leadgen_forms', 200, { id: '9001' })
  reply('GET /777', 200, ORIGINAL)
  reply('POST /777', 200, { success: true })
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.stubGlobal('fetch', async (input: URL, init: { method?: string; body?: string }) => {
    const url = new URL(String(input))
    const path = url.pathname.replace(/^\/v23\.0/, '')
    const method = init.method ?? 'GET'
    net.calls.push({ method, path, body: init.body === undefined ? undefined : JSON.parse(init.body), url })
    const route = net.routes.get(`${method} ${path}`) ?? { status: 404, body: { error: { message: `no route ${method} ${path}`, code: 803 } } }
    return new Response(JSON.stringify(route.body), { status: route.status })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('metaAdmin form actions (AC 4-6)', () => {
  it('createForm makes exactly one Graph request, posts to the page edge with the token as a query param, and audits level form', async () => {
    expect(await run({ action: 'createForm', name: 'F' })).toEqual({ formId: '9001', fieldMapAdded: false })
    expect(net.calls).toHaveLength(1)
    expect(net.calls[0]).toMatchObject({ method: 'POST', path: '/555/leadgen_forms' })
    expect(net.calls[0].url.searchParams.get('access_token')).toBe(TOKEN)
    expect(state.audit).toEqual([expect.objectContaining({ collection: 'meta_audit', level: 'form', action: 'createForm', result: 'ok', objectId: '9001' })])
  })

  it('a retryable 500 on create is still one attempt, audited as an error', async () => {
    reply('POST /555/leadgen_forms', 500, { error: { message: 'An unexpected error has occurred', code: 2 } })
    await expect(run({ action: 'createForm', name: 'F' })).rejects.toMatchObject({ code: 'unavailable' })
    expect(writes()).toHaveLength(1)
    expect(state.audit).toEqual([expect.objectContaining({ action: 'createForm', level: 'form', result: 'error' })])
  })

  it('formId "../x", "7 77", "" or a non-string is rejected before any request (no path injection)', async () => {
    for (const formId of ['../x', '7 77', '777/../../555', '', 777, '777?fields=access_token']) {
      for (const action of ['archiveForm', 'duplicateForm']) {
        await expect(run({ action, formId })).rejects.toMatchObject({ code: 'invalid-argument' })
      }
    }
    expect(net.calls).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('a formId padded with spaces is trimmed and hits /777 only', async () => {
    expect(await run({ action: 'archiveForm', formId: ' 777 ' })).toEqual({ archived: true })
    expect(net.calls.map(call => `${call.method} ${call.path}`)).toEqual(['POST /777'])
    expect(state.audit[0]).toMatchObject({ action: 'archiveForm', level: 'form', objectId: '777', result: 'ok' })
  })

  it('duplicateForm: read, then create, then archive, one request each', async () => {
    const result = await run({ action: 'duplicateForm', formId: '777', archiveOriginal: true })
    expect(result).toEqual({ formId: '9001', fieldMapAdded: false, archived: true })
    expect(net.calls.map(call => `${call.method} ${call.path}`)).toEqual(['GET /777', 'POST /555/leadgen_forms', 'POST /777'])
    expect(state.audit.map(row => [row.action, row.level])).toEqual([['duplicateForm', 'form'], ['archiveForm', 'form']])
  })

  it('duplicateForm without archiveOriginal never archives', async () => {
    expect(await run({ action: 'duplicateForm', formId: '777', archiveOriginal: 'true' })).toEqual({ formId: '9001', fieldMapAdded: false, archived: false })
    expect(writes().map(call => call.path)).toEqual(['/555/leadgen_forms'])
  })

  it('duplicateForm: a failed create never archives the original', async () => {
    reply('POST /555/leadgen_forms', 400, { error: { message: 'Invalid parameter', code: 100 } })
    await expect(run({ action: 'duplicateForm', formId: '777', archiveOriginal: true })).rejects.toMatchObject({ code: 'unavailable' })
    expect(writes().map(call => call.path)).toEqual(['/555/leadgen_forms'])
    expect(state.audit.map(row => [row.action, row.result])).toEqual([['duplicateForm', 'error']])
  })

  it('duplicateForm: archive fails with #190 -> copy kept, {archived:false, archiveError}, both audited, archive not retried', async () => {
    reply('POST /777', 401, expired)
    const result = await run({ action: 'duplicateForm', formId: '777', archiveOriginal: true })
    expect(result).toMatchObject({ formId: '9001', archived: false })
    expect(String(result.archiveError)).toMatch(/Session has expired/)
    expect(writes().map(call => call.path)).toEqual(['/555/leadgen_forms', '/777'])
    expect(state.audit.map(row => [row.action, row.result, row.level])).toEqual([['duplicateForm', 'ok', 'form'], ['archiveForm', 'error', 'form']])
  })

  it('duplicateForm of a form whose Graph read returns no questions builds the copy from the default questions', async () => {
    reply('GET /777', 200, { name: 'Old form' })
    await run({ action: 'duplicateForm', formId: '777' })
    expect((writes()[0].body as Data).questions).toEqual(defaults.defaultQuestions.map(type => ({ type })))
  })

  it('duplicateForm of a form whose Graph read returns questions: [] is rejected (no PHONE) after the read only', async () => {
    reply('GET /777', 200, { ...ORIGINAL, questions: [] })
    await expect(run({ action: 'duplicateForm', formId: '777' })).rejects.toMatchObject({ code: 'invalid-argument' })
    expect(writes()).toHaveLength(0)
    expect(state.audit).toHaveLength(0)
  })

  it('duplicateForm of a 200-character original yields a 200-character copy name', async () => {
    reply('GET /777', 200, { ...ORIGINAL, name: 'n'.repeat(200) })
    await run({ action: 'duplicateForm', formId: '777' })
    expect(String((writes()[0].body as Data).name)).toHaveLength(200)
  })

  it('the token never reaches an audit row, the thrown error or archiveError, in raw, encoded or access_token= form', async () => {
    reply('POST /555/leadgen_forms', 401, expired)
    const error = await run({ action: 'createForm', name: 'F' }).catch((caught: Error) => caught)
    reply('POST /555/leadgen_forms', 200, { id: '9001' })
    reply('POST /777', 401, expired)
    const dup = await run({ action: 'duplicateForm', formId: '777', archiveOriginal: true })
    await run({ action: 'archiveForm', formId: '777' }).catch(() => undefined)
    const dump = JSON.stringify({ audit: state.audit, message: (error as Error).message, dup })
    expect(state.audit.length).toBeGreaterThanOrEqual(4)
    for (const leak of [TOKEN, encodeURIComponent(TOKEN), 'tok/en=ZDZD', 'EAABsbCS1iHgBAKZC']) expect(dump).not.toContain(leak)
  })

  it('a "Page Access Token" error exchanges the token once and re-sends the write once (the only re-send allowed)', async () => {
    const exchanged = 'EAAPAGEtokenPAGEtokenPAGE'
    reply('POST /555/leadgen_forms', 400, { error: { message: '(#190) This method must be called with a Page Access Token', code: 190 } })
    reply('GET /555', 200, { access_token: exchanged })
    await expect(run({ action: 'createForm', name: 'F' })).rejects.toMatchObject({ code: 'failed-precondition' })
    expect(net.calls.map(call => `${call.method} ${call.path}`)).toEqual(['POST /555/leadgen_forms', 'GET /555', 'POST /555/leadgen_forms'])
    expect(net.calls[2].url.searchParams.get('access_token')).toBe(exchanged)
    expect(state.audit).toHaveLength(1)
    expect(JSON.stringify(state.audit)).not.toContain(exchanged)
  })
})
