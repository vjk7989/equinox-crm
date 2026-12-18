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

describe('empty placeholders render tidy text (#4-6)', async () => {
  const { renderTemplate, blankContext, leadContext, DEFAULT_TEMPLATES } = await import('./templates')

  it('never prints undefined, null or NaN and collapses the gap', () => {
    const context = blankContext({ name: 'Asha Rao', exec: 'Ravi' })
    expect(renderTemplate('We have {{config}} homes, {{first_name}}', context)).toBe('We have homes, Asha')
    expect(renderTemplate('Budget {{budget}}.', context)).toBe('Budget.')
    expect(renderTemplate('Hi {{city}} {{name}}', context)).toBe('Hi Asha Rao')
  })

  it('treats legacy "undefined" and "null" strings on a lead as empty', () => {
    const context = leadContext({ name: 'Asha', config: 'undefined', city: 'null', budget: 0 }, [])
    expect(renderTemplate('{{config}}|{{city}}|{{budget}}', context)).toBe('||')
    expect(renderTemplate('{{first_name}} wants {{config}} {{city}} homes', context)).not.toMatch(/undefined|null|\s{2}/)
  })

  it('leaves filled text and newlines untouched', () => {
    expect(renderTemplate('Dear {{name}},\n\nBye', blankContext({ name: 'A' }))).toBe('Dear A,\n\nBye')
  })

  it('built-in presets read well with no config or budget', () => {
    const context = blankContext({ name: 'Asha Rao', project: 'Regal Park', exec: 'Ravi' })
    for (const template of DEFAULT_TEMPLATES) expect(renderTemplate(template.body, context), template.id).not.toMatch(/undefined|null|\{\{|[ \t]{2}/)
  })
})

describe('{{budget}} placeholder (#47)', async () => {
  const { renderTemplate, leadContext } = await import('./templates')
  const render = (lead: Record<string, unknown>, labels?: Record<string, string>) => renderTemplate('Budget {{budget}} ok', leadContext({ name: 'A', ...lead }, [], labels))

  it('prefers the range label, then a legacy budget above zero, else collapses', () => {
    expect(render({ budgetRange: '₹1–1.5Cr', budget: 5000000 })).toBe('Budget ₹1–1.5Cr ok')
    expect(render({ budget: 8500000 })).toMatch(/^Budget .*85.* ok$/)
    expect(render({ budget: 0 })).toBe('Budget ok')
    expect(render({})).toBe('Budget ok')
  })

  it('resolves an admin-added range through the label map and drops an unknown custom id', () => {
    expect(render({ budgetRange: 'c-abc123' }, { 'c-abc123': 'Above 5Cr' })).toBe('Budget Above 5Cr ok')
    expect(render({ budgetRange: 'c-abc123' })).toBe('Budget ok')
  })
})
