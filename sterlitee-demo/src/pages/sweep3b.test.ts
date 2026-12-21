import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { paymentsEmptyMessage } from './Payables'
import { NO_TAGS_HINT } from '../crm/TagChips'

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

describe('Payments tab empty hint', () => {
  it('points to Ageing only when something is owed', () => {
    expect(paymentsEmptyMessage(true)).toBe('No payments yet. Request one from the Ageing tab.')
    expect(paymentsEmptyMessage(false)).toBe('Nothing is owed to vendors right now.')
  })
})

describe('record page back button', () => {
  it('has an accessible name that survives the hidden label on phones', () => {
    expect(read('./RecordPage.tsx')).toContain('aria-label={`Back to ${config.plural.toLowerCase()}`}')
  })
})

describe('Tags filter with no tags', () => {
  it('says so instead of rendering an empty control', () => {
    expect(NO_TAGS_HINT).toBe('No tags yet')
    expect(read('../crm/TagChips.tsx')).toMatch(/shown\.length === 0 && <span className="muted" aria-disabled="true">\{NO_TAGS_HINT\}/)
  })
})

describe('Settings, Users tooltips', () => {
  const homes = read('./Homes.tsx')
  it('explains the locked main admin row and Reactivate', () => {
    expect(homes).toContain(`const LOCKED_ADMIN_HINT = "The main admin account can't be changed here"`)
    expect((homes.match(/protectedUser \? LOCKED_ADMIN_HINT/g) ?? []).length).toBe(3)
    expect(homes).toContain("'Let this person sign in again'")
  })
})

describe('Leads sorting wiring', () => {
  it('sorts chip columns by label with the shared helper', () => {
    const app = read('../App.tsx')
    expect(app).toContain("column?.kind === 'chip' && column.list")
    expect(app).toContain('out = sortRows(out, sort, value')
  })
})
