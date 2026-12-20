import { describe, expect, it } from 'vitest'
import { scheduleErrorField } from './scheduleFields'

describe('scheduleErrorField', () => {
  it.each([['Choose a date and time', 'start'], ['Duration must be 15 to 240 minutes', 'minutes'], ['Choose who this is for', 'exec'], ['Choose a project', 'project'], ['A site visit needs a lead', ''], ['', '']])('%s -> %s', (message, field) => expect(scheduleErrorField(message)).toBe(field))
})
