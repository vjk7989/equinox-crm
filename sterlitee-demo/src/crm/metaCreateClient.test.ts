import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('../firebase', () => ({ functions: {} }))

import { DEFAULT_META_MANAGE } from '../../functions/src/metaManageSettings'
import { isProcessing, isStuck, istMs, isAwaitingApproval, refreshText, allStepErrors, buildPayload, defaultStart, estimateText, imageProblem, initialWizard, isUnfinished, publishOutcome, toBuildDoc, validateStep, type WizardState } from './metaCreateClient'

const defaults = { ...DEFAULT_META_MANAGE.campaign, location: { lat: 17.4, lng: 78.5, label: 'Hyderabad' } }
const NOW = new Date('2026-12-19T10:00:00Z')
const filled = (): WizardState => ({ ...initialWizard(defaults, NOW), campaignName: 'Villas Jan', formId: '12345', imageHash: 'abc', primaryText: 'Own a villa', headline: 'Regal Park' })

describe('initialWizard', () => {
  it('starts from the settings and starts tomorrow 9am', () => {
    const state = initialWizard(defaults, NOW)
    expect(state).toMatchObject({ budgetKind: 'daily', budget: '1000', lat: '17.4', lng: '78.5', radiusKm: '25', cta: 'SIGN_UP', startTime: '2026-12-20T09:00' })
    expect(defaultStart(new Date('2026-12-19T20:00:00Z'))).toBe('2026-12-21T09:00')
  })
  it('leaves coordinates empty when settings have none', () => {
    expect(initialWizard(DEFAULT_META_MANAGE.campaign, NOW)).toMatchObject({ lat: '', lng: '' })
  })
})

describe('validateStep', () => {
  it('a filled wizard has no problems', () => {
    expect(allStepErrors(filled(), defaults)).toEqual([])
  })
  it('campaign step needs a name', () => {
    expect(validateStep('campaign', { ...filled(), campaignName: '  ' }, defaults)).toEqual(['Campaign name is required.'])
    expect(validateStep('campaign', { ...filled(), campaignName: 'x'.repeat(201) }, defaults)).toHaveLength(1)
  })
  it('audience step checks budget, dates, form and location', () => {
    const errors = (changes: Partial<WizardState>) => validateStep('audience', { ...filled(), ...changes }, defaults).join(' | ')
    expect(errors({ budget: '0' })).toContain('Budget')
    expect(errors({ budget: '10.5' })).toContain('Budget')
    expect(errors({ budget: '10000001' })).toContain('too large')
    expect(errors({ startTime: '' })).toContain('Start time')
    expect(errors({ budgetKind: 'lifetime' })).toContain('needs an end date')
    expect(errors({ endTime: '2026-12-19T09:00' })).toContain('Start must be before the end')
    expect(errors({ formId: '' })).toContain('lead form')
    expect(errors({ lat: '' })).toContain('Latitude')
    expect(errors({ lng: '181' })).toContain('Longitude')
    expect(errors({ radiusKm: '81' })).toContain('Radius')
    expect(errors({ radiusKm: '' })).toContain('Radius')
    expect(errors({ budgetKind: 'lifetime', endTime: '2027-01-30T09:00' })).toBe('')
  })
  it('ad step checks image, texts and the button', () => {
    const errors = (changes: Partial<WizardState>) => validateStep('ad', { ...filled(), ...changes }, defaults).join(' | ')
    expect(errors({ imageHash: '' })).toContain('Upload an image')
    expect(errors({ primaryText: ' ' })).toContain('Primary text is required')
    expect(errors({ primaryText: 'x'.repeat(2001) })).toContain('2,000')
    expect(errors({ headline: '' })).toContain('Headline is required')
    expect(errors({ headline: 'x'.repeat(256) })).toContain('255')
    expect(errors({ cta: 'CALL_NOW' })).toContain('allowed button')
  })
})

describe('buildPayload', () => {
  it('daily budget, no end date', () => {
    expect(buildPayload({ ...filled(), campaignName: ' Villas Jan ', budget: '1,500', primaryText: ' Own ' })).toEqual({
      campaignName: 'Villas Jan', dailyBudget: 1500, startTime: '2026-12-20T09:00', formId: '12345', lat: 17.4, lng: 78.5, radiusKm: 25, primaryText: 'Own', headline: 'Regal Park', cta: 'SIGN_UP', imageHash: 'abc',
    })
  })
  it('lifetime budget carries the end date and no daily budget', () => {
    const payload = buildPayload({ ...filled(), budgetKind: 'lifetime', budget: '30000', endTime: '2027-01-20T09:00' })
    expect(payload).toMatchObject({ lifetimeBudget: 30000, endTime: '2027-01-20T09:00' })
    expect(payload).not.toHaveProperty('dailyBudget')
  })
})

describe('imageProblem', () => {
  it('accepts JPG and PNG up to 5 MB only', () => {
    expect(imageProblem({ type: 'image/jpeg', size: 1000 })).toBeNull()
    expect(imageProblem({ type: 'image/png', size: 5 * 1024 * 1024 })).toBeNull()
    expect(imageProblem({ type: 'image/gif', size: 1000 })).toMatch(/JPG or PNG/)
    expect(imageProblem({ type: 'image/png', size: 5 * 1024 * 1024 + 1 })).toMatch(/5 MB/)
    expect(imageProblem({ type: 'image/png', size: 0 })).toMatch(/empty/)
  })
})

describe('estimate, builds and publish results', () => {
  it('words the estimate, and says nothing without one', () => {
    expect(estimateText(null)).toBe('')
    expect(estimateText({ dailyReachLow: 1200, dailyReachHigh: 3400, monthlyAudience: 250000 })).toBe('About 1,200 to 3,400 people reached per day, audience of up to 2,50,000 people a month')
    expect(estimateText({ dailyReachLow: 500, dailyReachHigh: 500, monthlyAudience: null })).toBe('About 500 people reached per day')
    expect(estimateText({ dailyReachLow: null, dailyReachHigh: null, monthlyAudience: null })).toBe('')
  })
  it('only building, failed and built builds are unfinished', () => {
    for (const status of ['building', 'failed', 'built']) expect(isUnfinished(status)).toBe(true)
    for (const status of ['published', 'pending-approval', 'discarded', undefined, 5]) expect(isUnfinished(status)).toBe(false)
  })
  it('reads a build doc with a safe title', () => {
    expect(toBuildDoc('b1', { status: 'failed', step: 'adset', error: 'x', input: { campaignName: 'Villas' } })).toEqual({ id: 'b1', status: 'failed', step: 'adset', error: 'x', campaignName: 'Villas' })
    expect(toBuildDoc('b2', {}).campaignName).toBe('Untitled campaign')
  })
  it('maps the publish result', () => {
    expect(publishOutcome({ result: 'published' }).kind).toBe('published')
    expect(publishOutcome({ result: 'pending-approval' }).kind).toBe('pending')
    expect(publishOutcome({ result: 'x' }).kind).toBe('failed')
  })
})

describe('approval status', () => {
  it('knows a build awaiting approval and words the refresh result', () => {
    expect(isAwaitingApproval('pending-approval')).toBe(true)
    expect(isAwaitingApproval('built')).toBe(false)
    expect(refreshText('published')).toContain('live')
    expect(refreshText('built')).toContain('paused')
    expect(refreshText('pending-approval')).toContain('waiting')
    expect(refreshText('')).toContain('Nothing')
  })
})

describe('stuck builds', () => {
  const now = new Date('2026-12-20T10:00:00Z')
  it('a publish or resume is processing until its lock has passed', () => {
    expect(isProcessing('publishing')).toBe(true)
    expect(isProcessing('built')).toBe(false)
    expect(isStuck({ status: 'publishing', lockUntil: now.getTime() + 1000 }, now)).toBe(false)
    expect(isStuck({ status: 'resuming', lockUntil: now.getTime() - 1 }, now)).toBe(true)
    expect(isStuck({ status: 'resuming' }, now)).toBe(true)
    expect(isStuck({ status: 'built', lockUntil: 0 }, now)).toBe(false)
  })
  it('reads lockUntil from the build doc', () => {
    expect(toBuildDoc('b', { status: 'publishing', lockUntil: 5 }).lockUntil).toBe(5)
    expect(toBuildDoc('b', { status: 'publishing', lockUntil: 'x' })).not.toHaveProperty('lockUntil')
  })
})

describe('start and end times', () => {
  it('reads India time and refuses non-dates', () => {
    expect(istMs('2026-12-20T09:00')).toBe(Date.parse('2026-12-20T03:30:00Z'))
    expect(istMs('2026-13-01T09:00')).toBeNaN()
    expect(istMs('soon')).toBeNaN()
  })
  it('refuses a start in the past only when given a clock, with 5 minutes of leeway', () => {
    const state = { ...filled(), startTime: '2026-12-20T09:00' }
    const at = (iso: string) => validateStep('audience', state, defaults, new Date(iso)).join()
    expect(at('2026-12-20T03:34:00Z')).toBe('')
    expect(at('2026-12-20T03:36:00Z')).toContain('in the past')
    expect(validateStep('audience', state, defaults)).toEqual([])
  })
})
