// Saving one settings section rewrites the whole document (sharedStore saveDocument uses set without merge), so nothing may be lost on the way.
import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, auth: {}, storage: {}, functions: {}, app: {} }))
const { CRM_SETTINGS_SPEC, DEFAULT_CRM_SETTINGS } = await import('./crmSettings')
const { DEFAULT_MARKETING } = await import('../../functions/src/marketing/mktLib')

type Doc = Record<string, any>
// What useSharedDocuments.settle does: read, change, write.
const saveSection = (stored: Doc, change: (current: any) => any = current => ({ ...current, marketing: { ...DEFAULT_MARKETING, alerts: { ...DEFAULT_MARKETING.alerts, email: true } } })) =>
  CRM_SETTINGS_SPEC.toRemote(change(CRM_SETTINGS_SPEC.fromRemote(stored))) as Doc

describe('saving any settings section', () => {
  const stored = { ...structuredClone(DEFAULT_CRM_SETTINGS), support: { email: 'help@example.com', phone: '' } } as Doc
  it('keeps every section the client knows', () => {
    const { marketing, updatedAt: _at, version: _version, ...rest } = saveSection(stored)
    const { marketing: _old, ...expected } = CRM_SETTINGS_SPEC.fromRemote(stored) as Doc
    expect(marketing.alerts.email).toBe(true)
    expect(rest).toEqual(expected)
  })
  it.each(['command', 'some-later-key'])('keeps the %s key', key => {
    expect(saveSection({ ...stored, [key]: { level: 7 } })[key]).toEqual({ level: 7 })
  })
  it('keeps task settings, and keys inside them it does not know', () => {
    const tasks = { reportDaysBack: 3, manageRoles: ['hr'], escalationSteps: [{ afterHours: 4, level: 2, role: '' }], level: 7 }
    expect(saveSection({ ...stored, tasks }).tasks).toEqual(tasks)
  })
  it('another section’s save keeps marketing', () => {
    const marketing = { ...DEFAULT_MARKETING, sourceGroups: [], alerts: { budgetPercents: [], cplPaise: 1, inApp: false, email: true } }
    expect(saveSection({ ...stored, marketing }, current => ({ ...current, support: { email: '', phone: '1' } })).marketing).toEqual(marketing)
  })
})
