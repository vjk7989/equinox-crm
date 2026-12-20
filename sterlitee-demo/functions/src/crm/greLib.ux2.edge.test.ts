import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_GRE, MAX_IDLE_SECONDS, sanitizeGre } from './greLib'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')

// UX2-C7: idle period before the GRE desk offers to clear an abandoned form.
describe('UX2-C7 sanitizeGre idleSeconds', () => {
  it('defaults to 120 with a 3600 ceiling', () => {
    expect(DEFAULT_GRE.idleSeconds).toBe(120)
    expect(MAX_IDLE_SECONDS).toBe(3600)
    expect(sanitizeGre(undefined).idleSeconds).toBe(120)
    expect(sanitizeGre({}).idleSeconds).toBe(120)
  })
  it('0 is kept (turns the feature off)', () => {
    expect(sanitizeGre({ idleSeconds: 0 }).idleSeconds).toBe(0)
  })
  it('1 and 3600 kept; above 3600 is clamped to 3600', () => {
    expect(sanitizeGre({ idleSeconds: 1 }).idleSeconds).toBe(1)
    expect(sanitizeGre({ idleSeconds: 3600 }).idleSeconds).toBe(3600)
    expect(sanitizeGre({ idleSeconds: 3601 }).idleSeconds).toBe(3600)
  })
  it('negative whole numbers mean off (0); negative decimals fall back', () => {
    for (const idleSeconds of [-1, -3600]) expect(sanitizeGre({ idleSeconds }).idleSeconds).toBe(0)
    expect(sanitizeGre({ idleSeconds: -0.5 }).idleSeconds).toBe(120)
  })
  it('-0 is accepted as 0 (off)', () => {
    expect(sanitizeGre({ idleSeconds: -0 }).idleSeconds === 0).toBe(true)
  })
  it('strings, NaN, Infinity, decimals, booleans, null and objects fall back', () => {
    for (const idleSeconds of ['120', '0', '', NaN, Infinity, -Infinity, 30.5, true, null, {}, [60]]) expect(sanitizeGre({ idleSeconds }).idleSeconds).toBe(120)
  })
  it('a junk idleSeconds does not disturb the rest of the settings', () => {
    const out = sanitizeGre({ idleSeconds: 'x', waOptIn: { show: false, label: 'Opt in' } })
    expect(out.waOptIn).toEqual({ show: false, label: 'Opt in' })
    expect(out.idleSeconds).toBe(120)
  })
  it('sanitize is idempotent for idleSeconds', () => {
    for (const idleSeconds of [0, 1, 45, 3600]) expect(sanitizeGre(sanitizeGre({ idleSeconds })).idleSeconds).toBe(idleSeconds)
  })
})

describe('UX2-C7 server config and admin input', () => {
  it('greConfig replies with idleSeconds from the sanitized settings', () => {
    const source = read('../greDesk.ts')
    const reply = source.slice(source.indexOf('export const greConfig'), source.indexOf('export const greLookup') > 0 ? source.indexOf('export const greLookup') : undefined)
    expect(reply).toContain('idleSeconds: ctx.gre.idleSeconds')
  })
  it('the admin field clamps to 0..MAX_IDLE_SECONDS whole seconds, blank meaning 0', () => {
    const section = read('../../../src/pages/crmSettings/GreDeskSection.tsx')
    expect(section).toContain('min={0} max={MAX_IDLE_SECONDS} step={1} value={draft.idleSeconds}')
    expect(section).toContain('idleSeconds: Math.min(MAX_IDLE_SECONDS, Math.max(0, Math.round(Number(event.target.value)) || 0))')
  })
})
