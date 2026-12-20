import { describe, expect, it } from 'vitest'
import { SAVE_ERROR, saveErrorText } from './useSubmit'

describe('saveErrorText', () => {
  it('names the Firestore error code', () => {
    expect(saveErrorText({ code: 'permission-denied' })).toBe("Couldn't save (permission denied). Check your connection and try again.")
    expect(saveErrorText({ code: 'functions/not-found' })).toContain('(not found)')
  })
  it('keeps the friendly text when there is no code', () => {
    expect(saveErrorText(new Error('x'))).toBe(SAVE_ERROR)
    expect(saveErrorText(undefined)).toBe(SAVE_ERROR)
  })
})
