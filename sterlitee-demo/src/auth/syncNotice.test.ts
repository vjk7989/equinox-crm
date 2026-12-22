import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { OFFLINE_TEXT, RECORDS_OFFLINE_TEXT, SyncNotice, isErrorToast } from './SyncNotice'

describe('isErrorToast', () => {
  it.each(['Could not delete', 'Failed to save', 'Cannot schedule', 'Error: x'])('%s is an alert', message => expect(isErrorToast(message)).toBe(true))
  it.each(['Saved', 'Payment recorded', 'Undone'])('%s is a status', message => expect(isErrorToast(message)).toBe(false))
})

describe('offline banner', () => {
  const banner = (recordsUnsaved: boolean) => renderToString(createElement(SyncNotice, { status: { offline: true, lastSynced: 1, recordsUnsaved }, toast: '' })).replace(/&#x27;/g, "'")
  it('claims a device copy only when records are not affected', () => {
    expect(banner(false)).toContain(OFFLINE_TEXT)
    expect(banner(true)).toContain(RECORDS_OFFLINE_TEXT)
    expect(banner(true)).not.toContain('saved on this device')
  })
})
