import { describe, expect, it } from 'vitest'
import { isErrorToast } from './SyncNotice'

describe('isErrorToast', () => {
  it.each(['Could not delete', 'Failed to save', 'Cannot schedule', 'Error: x'])('%s is an alert', message => expect(isErrorToast(message)).toBe(true))
  it.each(['Saved', 'Payment recorded', 'Undone'])('%s is a status', message => expect(isErrorToast(message)).toBe(false))
})
