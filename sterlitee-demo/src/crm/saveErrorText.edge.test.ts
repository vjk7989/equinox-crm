import { describe, expect, it, vi } from 'vitest'

// useSubmit.ts imports react for the hook; saveErrorText itself is pure.
vi.mock('react', () => ({ useRef: () => ({ current: false }), useState: (v: unknown) => [v, () => {}] }))

const { SAVE_ERROR, saveErrorText } = await import('./useSubmit')

const FALLBACK = "Couldn't save. Check your connection and try again."

describe('saveErrorText: Firebase codes', () => {
  it('permission-denied shows the exact AC text', () => {
    expect(saveErrorText({ code: 'permission-denied' })).toBe("Couldn't save (permission denied). Check your connection and try again.")
  })
  it('a FirebaseError-like Error with a code and message shows only the code', () => {
    const error = Object.assign(new Error('Missing or insufficient permissions. at foo (rules.js:12) boss@example.com'), { code: 'permission-denied' })
    const text = saveErrorText(error)
    expect(text).toBe("Couldn't save (permission denied). Check your connection and try again.")
    expect(text).not.toMatch(/insufficient|rules\.js|@/)
  })
  it.each([
    ['unavailable', 'unavailable'],
    ['deadline-exceeded', 'deadline exceeded'],
    ['resource-exhausted', 'resource exhausted'],
    ['unauthenticated', 'unauthenticated'],
    ['not-found', 'not found'],
  ])('%s is mapped to readable words', (code, words) => {
    expect(saveErrorText({ code })).toBe(`Couldn't save (${words}). Check your connection and try again.`)
  })
  it.each([
    ['functions/permission-denied', 'permission denied'],
    ['firestore/unavailable', 'unavailable'],
    ['auth/network-request-failed', 'network request failed'],
    ['storage/unauthorized', 'unauthorized'],
  ])('prefixed code %s drops the service prefix', (code, words) => {
    expect(saveErrorText({ code })).toBe(`Couldn't save (${words}). Check your connection and try again.`)
  })
  it('an unknown but well-formed code is still shown in words', () => {
    expect(saveErrorText({ code: 'some-new-code' })).toBe("Couldn't save (some new code). Check your connection and try again.")
  })
  it('only the first period of the template is replaced', () => {
    const text = saveErrorText({ code: 'internal' })
    expect(text.endsWith('try again.')).toBe(true)
    expect(text.match(/\(/g)).toHaveLength(1)
  })
})

describe('saveErrorText: fallback to the old text', () => {
  it('SAVE_ERROR is unchanged', () => { expect(SAVE_ERROR).toBe(FALLBACK) })
  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'permission-denied'],
    ['a number', 403],
    ['true', true],
    ['an empty object', {}],
    ['an Error without a code', new Error('boom at x.js:1 secret@example.com')],
    ['an empty code', { code: '' }],
  ])('%s falls back exactly', (_label, error) => {
    expect(saveErrorText(error)).toBe(FALLBACK)
  })
})

// Bugs: any truthy `code` value is String()-ed and shown verbatim, so non-string or non-Firebase codes leak.
// src/crm/useSubmit.ts:7 builds `code` from String(error.code) with no shape check.
// Fix: only accept `typeof code === 'string' && /^([a-z]+\/)?[a-z]+(-[a-z]+)*$/.test(code) && code.length <= 40`, else fall back to SAVE_ERROR.
describe('saveErrorText: never shows raw internals', () => {
  it('code: null falls back (shows "(null)" today)', () => {
    expect(saveErrorText({ code: null })).toBe(FALLBACK)
  })
  it('code: undefined falls back (shows "(undefined)" today)', () => {
    expect(saveErrorText({ code: undefined })).toBe(FALLBACK)
  })
  it('code: object falls back (shows "[object Object]" today)', () => {
    expect(saveErrorText({ code: { nested: 1 } })).toBe(FALLBACK)
  })
  it('numeric code falls back (shows "(500)" today)', () => {
    expect(saveErrorText({ code: 500 })).toBe(FALLBACK)
  })
  it('a code carrying a stack trace and an email is not shown', () => {
    const text = saveErrorText({ code: 'Error: boom\n    at save (useSubmit.ts:20:5) boss@example.com' })
    expect(text).not.toMatch(/useSubmit\.ts|@|\n/)
  })
  it('a long server text code is not shown', () => {
    const text = saveErrorText({ code: 'x'.repeat(500) })
    expect(text.length).toBeLessThanOrEqual(FALLBACK.length + 50)
  })
})
