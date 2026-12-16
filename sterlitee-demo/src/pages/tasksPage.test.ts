import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Tasks.tsx keeps its helpers private, so these are source-level checks.
const source = readFileSync(fileURLToPath(new URL('./Tasks.tsx', import.meta.url)), 'utf8')

describe('Tasks page (T12.7)', () => {
  it('no longer uses prompt()', () => {
    expect(source).not.toMatch(/\bprompt\(/)
  })

  it('shows the three calendar sync badges', () => {
    for (const text of ['"Synced"', '"Calendar not connected"', '"Pending"']) expect(source).toContain(text)
  })

  it('hides the sync badge for cancelled items', () => {
    expect(source).toMatch(/if \(item\.state === 'Cancelled'\) return null/)
  })

  it('maps every visit status to a task state', () => {
    for (const status of ['Scheduled', 'Rescheduled', 'Completed', "'No-show'", 'Cancelled']) expect(source).toMatch(new RegExp(`${status}: '(Open|Done|Cancelled)'`))
  })

  it('shows visits as site visits alongside tasks', () => {
    expect(source).toContain("kind: 'site_visit'")
    expect(source).toContain('title: `Site visit: ${visit.lead}`')
  })
})
