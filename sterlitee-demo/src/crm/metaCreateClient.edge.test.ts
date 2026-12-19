import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ functions: { app: 'test' } }))

import { httpsCallable } from 'firebase/functions'
import { applySpecialCategoryRules, validateBuild, type BuildInput, type CampaignDefaults as ServerDefaults } from '../../functions/src/metaCreateLib'
import { DEFAULT_META_MANAGE } from '../../functions/src/metaManageSettings'
import {
  MAX_IMAGE_BYTES, allStepErrors, buildCampaign, buildPayload, defaultStart, discardBuild, estimateText, imageProblem, initialWizard, isUnfinished, loadEstimate,
  publishBuild, publishOutcome, resumeBuild, toBuildDoc, uploadImage, validateStep, type Estimate, type PublishResult, type WizardState,
} from './metaCreateClient'

const defaults = { ...DEFAULT_META_MANAGE.campaign, location: { lat: 17.4, lng: 78.5, label: 'Hyderabad' } }
const serverDefaults = defaults as ServerDefaults
const NOW = new Date('2026-12-19T10:00:00Z')
const filled = (): WizardState => ({ ...initialWizard(defaults, NOW), campaignName: 'Villas Jan', formId: '12345', imageHash: 'abc', primaryText: 'Own a villa', headline: 'Regal Park' })

const callable = vi.mocked(httpsCallable)
const answer = (data: unknown) => {
  const run = vi.fn().mockResolvedValue({ data })
  callable.mockReturnValue(run as never)
  return run
}

describe('callable wrappers', () => {
  beforeEach(() => { callable.mockReset() })

  it('every wrapper calls metaCreate with its action and returns result.data', async () => {
    const run = answer({ ok: 1 })
    await expect(uploadImage('data:image/png;base64,AAAA', 'a.png')).resolves.toEqual({ ok: 1 })
    await expect(buildCampaign({ campaignName: 'X' })).resolves.toEqual({ ok: 1 })
    await expect(resumeBuild('b1')).resolves.toEqual({ ok: 1 })
    await expect(discardBuild('b1')).resolves.toEqual({ ok: 1 })
    expect(callable).toHaveBeenCalledWith({ app: 'test' }, 'metaCreate')
    expect(run.mock.calls.map(call => call[0])).toEqual([
      { action: 'uploadImage', base64: 'data:image/png;base64,AAAA', name: 'a.png' },
      { action: 'build', campaignName: 'X' },
      { action: 'resume', buildId: 'b1' },
      { action: 'discard', buildId: 'b1' },
    ])
  })

  it('publishBuild sends confirm:true only when asked, and never confirm:false', async () => {
    const run = answer({ needsConfirm: true })
    await publishBuild('b1', false)
    await publishBuild('b1', true)
    expect(run.mock.calls[0][0]).toEqual({ action: 'publish', buildId: 'b1' })
    expect(run.mock.calls[0][0]).not.toHaveProperty('confirm')
    expect(run.mock.calls[1][0]).toEqual({ action: 'publish', buildId: 'b1', confirm: true })
  })

  it('wrapper errors reach the caller (only the estimate swallows them)', async () => {
    callable.mockReturnValue(vi.fn().mockRejectedValue(new Error('functions/permission-denied')) as never)
    await expect(publishBuild('b1', true)).rejects.toThrow('permission-denied')
    await expect(buildCampaign({})).rejects.toThrow()
  })

  it('loadEstimate sends the location shape the server reads, with fixed 18-65 ages', async () => {
    const run = answer({ dailyReachLow: 1, dailyReachHigh: 2, monthlyAudience: 3 })
    await expect(loadEstimate(17.4, 78.5, 25)).resolves.toEqual({ dailyReachLow: 1, dailyReachHigh: 2, monthlyAudience: 3 })
    expect(run).toHaveBeenCalledWith({ action: 'estimate', location: { lat: 17.4, lng: 78.5 }, radiusKm: 25, ageMin: 18, ageMax: 65 })
  })

  it('loadEstimate resolves null when the call rejects', async () => {
    callable.mockReturnValue(vi.fn().mockRejectedValue(new Error('functions/not-found')) as never)
    await expect(loadEstimate(1, 2, 3)).resolves.toBeNull()
    callable.mockReturnValue(vi.fn().mockRejectedValue(undefined) as never)
    await expect(loadEstimate(1, 2, 3)).resolves.toBeNull()
  })

  it('loadEstimate resolves null even when the callable throws synchronously', async () => {
    callable.mockImplementation(() => { throw new Error('functions not initialised') })
    let result: Promise<unknown> | undefined
    expect(() => { result = loadEstimate(1, 2, 3) }).not.toThrow()
    await expect(result).resolves.toBeNull()
  })

  it('buildCampaign always sends action build, whatever the payload carries', async () => {
    const run = answer({})
    await buildCampaign({ ...buildPayload(filled()), action: 'publish', confirm: true })
    expect(run.mock.calls[0][0]).toMatchObject({ action: 'build' })
  })
})

describe('initialWizard date math (IST, UTC+05:30, no DST)', () => {
  afterEach(() => vi.useRealTimers())

  const startAt = (iso: string) => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(iso))
    return initialWizard(defaults).startTime
  }

  it('just before IST midnight, tomorrow is the next IST day', () => {
    expect(startAt('2026-12-19T18:29:59.999Z')).toBe('2026-12-20T09:00')
  })
  it('at 18:30Z it is already the next IST day, so tomorrow is two UTC dates ahead', () => {
    expect(startAt('2026-12-19T18:30:00.000Z')).toBe('2026-12-21T09:00')
    expect(startAt('2026-12-19T23:59:00.000Z')).toBe('2026-12-21T09:00')
  })
  it('just after IST midnight (still the previous UTC day)', () => {
    expect(startAt('2026-12-19T18:31:00Z')).toBe('2026-12-21T09:00')
  })
  it('UTC midnight is 05:30 IST of the same date', () => {
    expect(startAt('2026-12-20T00:00:00Z')).toBe('2026-12-21T09:00')
  })
  it('rolls over month, year and leap day', () => {
    expect(startAt('2026-12-31T12:00:00Z')).toBe('2027-01-01T09:00')
    expect(startAt('2028-02-28T12:00:00Z')).toBe('2028-02-29T09:00')
    expect(startAt('2027-02-28T12:00:00Z')).toBe('2027-03-01T09:00')
  })
  it('European and US DST switch days do not shift the IST day', () => {
    expect(defaultStart(new Date('2027-03-28T00:30:00Z'))).toBe('2027-03-29T09:00')
    expect(defaultStart(new Date('2027-03-14T07:00:00Z'))).toBe('2027-03-15T09:00')
    expect(defaultStart(new Date('2027-10-31T00:30:00Z'))).toBe('2027-11-01T09:00')
  })
  it('keeps coordinate 0, and an empty string only for null', () => {
    expect(initialWizard({ ...defaults, location: { lat: 0, lng: 0, label: '' } }, NOW)).toMatchObject({ lat: '0', lng: '0' })
    expect(initialWizard({ ...defaults, location: { lat: null, lng: 0, label: '' } }, NOW)).toMatchObject({ lat: '', lng: '0' })
  })
  it('a zero default budget starts invalid instead of silently valid', () => {
    const state = { ...filled(), budget: initialWizard({ ...defaults, defaultDailyBudget: 0 }, NOW).budget }
    expect(validateStep('audience', state, defaults).join()).toContain('Budget')
  })
  it('starts with nothing that could publish: no image, form or texts', () => {
    expect(initialWizard(defaults, NOW)).toMatchObject({ imageHash: '', imageUrl: '', formId: '', primaryText: '', headline: '', endTime: '', budgetKind: 'daily' })
  })
})

// Mirror of metaCreate.ts inputOf (99-125) and build (171-174); inputOf is not exported, so it is copied here.
const text = (value: unknown, max = 100) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
function serverProblems(body: Record<string, unknown>): string[] {
  const wire = JSON.parse(JSON.stringify(body)) as Record<string, unknown>
  const campaignName = text(wire.campaignName, 200)
  const dailyBudget = num(wire.dailyBudget)
  const lifetimeBudget = num(wire.lifetimeBudget)
  const merged: BuildInput = {
    campaignName,
    adsetName: campaignName ? `${campaignName} ad set` : '',
    adName: campaignName ? `${campaignName} ad` : '',
    ...(dailyBudget !== undefined || lifetimeBudget === undefined ? { dailyBudget: dailyBudget ?? serverDefaults.defaultDailyBudget } : {}),
    ...(lifetimeBudget !== undefined ? { lifetimeBudget } : {}),
    startTime: text(wire.startTime, 40),
    ...(text(wire.endTime, 40) ? { endTime: text(wire.endTime, 40) } : {}),
    lat: num(wire.lat) ?? (serverDefaults.location.lat || NaN),
    lng: num(wire.lng) ?? (serverDefaults.location.lng || NaN),
    radiusKm: num(wire.radiusKm) ?? serverDefaults.radiusKm,
    ageMin: 18,
    ageMax: 65,
    formId: typeof wire.formId === 'string' ? wire.formId.trim() : '',
    imageHash: text(wire.imageHash, 100),
    primaryText: typeof wire.primaryText === 'string' ? wire.primaryText : '',
    headline: typeof wire.headline === 'string' ? wire.headline : '',
    cta: text(wire.cta, 40) || serverDefaults.defaultCta,
  }
  if (merged.formId.length > 40) return ['Pick a lead form.']
  const { input } = applySpecialCategoryRules(merged, serverDefaults)
  return validateBuild(input, serverDefaults).problems
}
const clientOk = (changes: Partial<WizardState>) => allStepErrors({ ...filled(), ...changes }, defaults).length === 0
const serverOk = (changes: Partial<WizardState>) => serverProblems(buildPayload({ ...filled(), ...changes })).length === 0

type Fixture = [name: string, changes: Partial<WizardState>, client: boolean, server: boolean]
const FIXTURES: Fixture[] = [
  ['baseline', {}, true, true],
  ['budget 0', { budget: '0' }, false, true],
  ['budget 0.001', { budget: '0.001' }, false, true],
  ['budget over 1 crore', { budget: '10000001' }, false, false],
  ['budget beyond safe integer', { budget: '99999999999999999' }, false, true],
  ['lifetime without end', { budgetKind: 'lifetime' }, false, false],
  ['end before start', { endTime: '2026-12-19T09:00' }, false, false],
  ['end equal to start', { endTime: '2026-12-20T09:00' }, false, false],
  ['start in the past', { startTime: '2020-01-01T09:00' }, true, true],
  ['radius under housing minimum', { radiusKm: '10' }, true, true],
  ['radius 0.5', { radiusKm: '0.5' }, false, true],
  ['radius 80', { radiusKm: '80' }, true, true],
  ['radius 80.01', { radiusKm: '80.01' }, false, false],
  ['latitude 91', { lat: '91' }, false, false],
  ['latitude -90', { lat: '-90' }, true, true],
  ['latitude NaN', { lat: 'abc' }, false, true],
  ['longitude -180.0001', { lng: '-180.0001' }, false, false],
  ['empty headline', { headline: '  ' }, false, false],
  ['empty primary text', { primaryText: '' }, false, false],
  ['headline 255', { headline: 'x'.repeat(255) }, true, true],
  ['headline 256', { headline: 'x'.repeat(256) }, false, false],
  ['headline 255 plus trailing space', { headline: `${'x'.repeat(255)} ` }, false, true],
  ['primary text 2001', { primaryText: 'x'.repeat(2001) }, false, false],
  ['CTA not allowed', { cta: 'CALL_NOW' }, false, false],
  ['CTA empty', { cta: '' }, false, true],
  ['formId non-numeric', { formId: '12a' }, false, false],
  ['formId with spaces', { formId: ' 123 ' }, false, true],
  ['formId 41 digits', { formId: '1'.repeat(41) }, false, false],
  ['start month 13', { startTime: '2026-13-01T09:00' }, false, false],
  ['end not a date', { endTime: 'soon' }, false, false],
  ['end with seconds equal to start', { endTime: '2026-12-20T09:00:00' }, false, false],
  ['campaign name 201', { campaignName: 'x'.repeat(201) }, false, true],
]

describe('mirror check: client validation against applySpecialCategoryRules + validateBuild', () => {
  it.each(FIXTURES)('%s', (_name, changes, client, server) => {
    expect({ client: clientOk(changes), server: serverOk(changes) }).toEqual({ client, server })
  })

  it('server budget rule on raw numbers: 0 and 0.001 rejected, 1 crore is the cap', () => {
    const base = buildPayload(filled())
    const problems = (budget: number) => serverProblems({ ...base, dailyBudget: budget }).join()
    expect(problems(0)).toContain('more than zero')
    expect(problems(0.001)).toContain('more than zero')
    expect(problems(10_000_000)).toBe('')
    expect(problems(10_000_000.01)).toContain('too large')
    expect(serverProblems({ ...base, dailyBudget: 100, lifetimeBudget: 100, endTime: '2027-01-20T09:00' }).join()).toContain('not both')
  })

  it('housing: a small radius is raised to the minimum with a warning, not rejected', () => {
    const merged = { ageMin: 18, ageMax: 65, radiusKm: 10 }
    const { input, warnings } = applySpecialCategoryRules(merged, serverDefaults)
    expect(input.radiusKm).toBe(25)
    expect(warnings.join()).toContain('25 km')
  })

  it.each(FIXTURES.filter(([, , client, server]) => client && !server))('client must not accept what the server rejects: %s', (_name, changes) => {
    expect(clientOk(changes)).toBe(serverOk(changes))
  })
})

describe('buildPayload', () => {
  const BUILD_INPUT_KEYS: Array<keyof BuildInput> = ['campaignName', 'adsetName', 'adName', 'dailyBudget', 'lifetimeBudget', 'startTime', 'endTime', 'lat', 'lng', 'radiusKm', 'ageMin', 'ageMax', 'genders', 'detailedTargeting', 'exclusions', 'formId', 'imageHash', 'primaryText', 'headline', 'cta']

  it('only carries BuildInput field names, for both budget kinds', () => {
    for (const state of [filled(), { ...filled(), budgetKind: 'lifetime' as const, endTime: '2027-01-20T09:00' }]) {
      for (const key of Object.keys(buildPayload(state))) expect(BUILD_INPUT_KEYS).toContain(key)
    }
  })

  it('drops client-only state: budgetKind, preview data URL, image name, and any extra UI keys', () => {
    const state = { ...filled(), imageUrl: 'data:image/png;base64,AAAA', imageName: 'a.png', step: 'ad', busy: true, preview: 'data:x' } as WizardState
    const payload = buildPayload(state)
    for (const key of ['budgetKind', 'budget', 'imageUrl', 'imageName', 'step', 'busy', 'preview']) expect(payload).not.toHaveProperty(key)
    expect(JSON.stringify(payload)).not.toContain('data:')
  })

  it('never carries a status, bid or action field', () => {
    const payload = buildPayload({ ...filled(), status: 'ACTIVE', bid_amount: 5, bidStrategy: 'X', action: 'publish' } as WizardState)
    for (const key of Object.keys(payload)) expect(key).not.toMatch(/status|bid|action|confirm/i)
  })

  it('lifetime mode never sends a leftover daily budget, and daily mode never sends a lifetime budget', () => {
    const lifetime = buildPayload({ ...filled(), budgetKind: 'lifetime', budget: '30000', endTime: '2027-01-20T09:00', dailyBudget: 999 } as WizardState)
    expect(lifetime).not.toHaveProperty('dailyBudget')
    expect(lifetime.lifetimeBudget).toBe(30000)
    const daily = buildPayload({ ...filled(), lifetimeBudget: 999 } as WizardState)
    expect(daily).not.toHaveProperty('lifetimeBudget')
    expect(daily.dailyBudget).toBe(1000)
  })

  it('times are passed as YYYY-MM-DDTHH:mm with no offset, so the server reads them as IST', () => {
    const payload = buildPayload({ ...filled(), endTime: '2027-01-20T18:30' })
    expect(payload.startTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/)
    expect(payload.endTime).toBe('2027-01-20T18:30')
    expect(String(payload.startTime)).not.toMatch(/Z|[+-]\d{2}:\d{2}$/)
  })

  it('no end date means no endTime key at all', () => {
    expect(buildPayload({ ...filled(), endTime: '' })).not.toHaveProperty('endTime')
  })

  it('numbers are numbers and texts are trimmed', () => {
    expect(buildPayload({ ...filled(), lat: ' 17.5 ', lng: '78.25', radiusKm: '30', headline: '  Regal  ', budget: '₹ 1,500' })).toMatchObject({ lat: 17.5, lng: 78.25, radiusKm: 30, headline: 'Regal', dailyBudget: 1500 })
  })
})

describe('imageProblem', () => {
  it('exactly 5 MB passes, one byte over fails', () => {
    expect(MAX_IMAGE_BYTES).toBe(5_242_880)
    expect(imageProblem({ type: 'image/jpeg', size: MAX_IMAGE_BYTES })).toBeNull()
    expect(imageProblem({ type: 'image/jpeg', size: MAX_IMAGE_BYTES + 1 })).toMatch(/5 MB/)
    expect(imageProblem({ type: 'image/png', size: 1 })).toBeNull()
  })
  it('the type decides, not the name: a .png that is really a GIF fails', () => {
    const file = { name: 'photo.png', type: 'image/gif', size: 1000 }
    expect(imageProblem(file)).toMatch(/JPG or PNG/)
  })
  it('empty type, SVG, WebP and non-standard JPEG types fail', () => {
    for (const type of ['', 'image/svg+xml', 'image/webp', 'image/jpg', 'image/pjpeg', 'IMAGE/PNG', 'text/html']) expect(imageProblem({ type, size: 1000 })).toMatch(/JPG or PNG/)
  })
  it('zero size fails as empty; a wrong type is reported before size', () => {
    expect(imageProblem({ type: 'image/png', size: 0 })).toMatch(/empty/)
    expect(imageProblem({ type: 'image/gif', size: MAX_IMAGE_BYTES + 1 })).toMatch(/JPG or PNG/)
  })
})

describe('publishOutcome', () => {
  it('published and pending-approval are the only non-failures', () => {
    expect(publishOutcome({ result: 'published' })).toMatchObject({ kind: 'published' })
    expect(publishOutcome({ result: 'pending-approval', changeId: 'c', approvalId: 'a' })).toMatchObject({ kind: 'pending' })
    expect(publishOutcome({ result: 'pending-approval' }).text).not.toMatch(/live/i)
    expect(publishOutcome({ result: 'failed' })).toMatchObject({ kind: 'failed' })
  })
  it('unknown, near-miss and malformed results never read as success', () => {
    for (const result of ['', 'Published', ' published', 'published ', 'ok', 'pending', 'PENDING-APPROVAL', 'true', 'built']) expect(publishOutcome({ result }).kind).toBe('failed')
    for (const bad of [{}, { result: undefined }, { result: null }, { result: true }, { result: ['published'] }, { needsConfirm: true }]) expect(publishOutcome(bad as unknown as PublishResult).kind).toBe('failed')
  })
  it('a preview with a non-success result still fails', () => {
    expect(publishOutcome({ needsConfirm: true, result: 'x' } as unknown as PublishResult).kind).toBe('failed')
  })
  it('a response that still asks for confirmation is never reported as published', () => {
    expect(publishOutcome({ needsConfirm: true, result: 'published' } as unknown as PublishResult).kind).not.toBe('published')
  })
})

describe('isUnfinished', () => {
  it('building, failed and built only', () => {
    for (const status of ['building', 'failed', 'built']) expect(isUnfinished(status)).toBe(true)
    for (const status of ['discarded', 'published', 'pending-approval', 'publishing', 'resuming', 'unknown', '', 'Built', ' built', null, {}, ['built']]) expect(isUnfinished(status)).toBe(false)
  })
})

describe('toBuildDoc', () => {
  it('copes with odd documents', () => {
    expect(toBuildDoc('b', { status: null, step: 3, error: { message: 'x' }, input: [] })).toEqual({ id: 'b', status: '', step: undefined, error: undefined, campaignName: 'Untitled campaign' })
    expect(toBuildDoc('b', { status: 'built', input: { campaignName: '' } }).campaignName).toBe('Untitled campaign')
    expect(toBuildDoc('b', { status: 'built', input: { campaignName: 42 } }).campaignName).toBe('Untitled campaign')
    expect(toBuildDoc('b', { status: 'built', input: null }).campaignName).toBe('Untitled campaign')
  })
})

describe('estimateText', () => {
  const estimate = (changes: Partial<Estimate>): Estimate => ({ dailyReachLow: 1000, dailyReachHigh: 2000, monthlyAudience: 50000, ...changes })
  it('null gives an empty string', () => {
    expect(estimateText(null)).toBe('')
  })
  it('a missing half of the daily range drops the daily part', () => {
    expect(estimateText(estimate({ dailyReachLow: null }))).toBe('audience of up to 50,000 people a month')
    expect(estimateText(estimate({ dailyReachHigh: null, monthlyAudience: null }))).toBe('')
  })
  it('zero is a real number, not "no estimate"', () => {
    expect(estimateText({ dailyReachLow: 0, dailyReachHigh: 0, monthlyAudience: 0 })).toBe('About 0 people reached per day, audience of up to 0 people a month')
  })
  it('huge numbers use Indian grouping', () => {
    expect(estimateText(estimate({ dailyReachLow: 1_00_00_000, dailyReachHigh: 2_50_00_000, monthlyAudience: 1e9 }))).toBe('About 1,00,00,000 to 2,50,00,000 people reached per day, audience of up to 1,00,00,00,000 people a month')
  })
  it('low above high is shown in ascending order', () => {
    expect(estimateText(estimate({ dailyReachLow: 3400, dailyReachHigh: 1200 }))).toContain('About 1,200 to 3,400')
  })
  it('missing keys do not throw', () => {
    expect(() => estimateText({} as Estimate)).not.toThrow()
    expect(() => estimateText({ dailyReachLow: 5, dailyReachHigh: 9 } as Estimate)).not.toThrow()
  })
})
