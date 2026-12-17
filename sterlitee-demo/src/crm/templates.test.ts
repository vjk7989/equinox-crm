import { describe, expect, it } from 'vitest'
import { TEMPLATES_SPEC } from './templates'

const doc = (trigger: Record<string, unknown>) => ({
  templates: [{ id: 'tpl-1', name: 'Welcome', channel: 'whatsapp', body: 'Hi {{name}}', api: { enabled: true, name: 'welcome', language: 'en', category: 'Utility' }, triggers: [{ id: 'tr-1', ...trigger }] }],
})
const triggerOf = (trigger: Record<string, unknown>) => (TEMPLATES_SPEC.fromRemote(doc(trigger)).templates[0] as { triggers?: unknown[] }).triggers?.[0]

describe('new_lead trigger source (T15 custom ids)', () => {
  it('keeps a built-in source', () => {
    expect(triggerOf({ kind: 'new_lead', source: 'Google Ads' })).toEqual({ id: 'tr-1', kind: 'new_lead', source: 'Google Ads' })
  })

  it('keeps an admin-added source id', () => {
    expect(triggerOf({ kind: 'new_lead', source: 'c-newspaper' })).toEqual({ id: 'tr-1', kind: 'new_lead', source: 'c-newspaper' })
  })

  it.each(['Newspaper', 'c-ab', 'C-NEWS', 7, undefined])('an unknown source %p becomes "any source" (blank)', source => {
    expect(triggerOf({ kind: 'new_lead', source })).toEqual({ id: 'tr-1', kind: 'new_lead', source: '' })
  })
})
