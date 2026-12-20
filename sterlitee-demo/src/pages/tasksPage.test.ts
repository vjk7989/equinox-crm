import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Tasks.tsx keeps its helpers private, so these are source-level checks.
const source = readFileSync(fileURLToPath(new URL('./Tasks.tsx', import.meta.url)), 'utf8')

describe('Tasks page (T12.7)', () => {
  it('only the checkbox toggles done: the row is not a label', () => {
    expect(source).not.toMatch(/<label[^>]*className=\{'task'/)
    expect(source).toContain('aria-label={`Mark ${item.title} done`}')
    expect(source.match(/toggle\(item\)/g)).toHaveLength(1)
  })

  it('no longer uses prompt()', () => {
    expect(source).not.toMatch(/\bprompt\(/)
  })

  it('shows Synced/Pending badges and one admin-only calendar banner', () => {
    for (const text of ['"Synced"', '"Pending"', "role.id === 'admin'", "Google Calendar isn't connected"]) expect(source).toContain(text)
    expect(source).not.toContain('"Calendar not connected"')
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
