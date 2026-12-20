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

describe('E5b email triggers and merge fields', () => {
  it('flags unknown merge fields but not numbered variables', async () => {
    const { unknownPlaceholders } = await import('./templates')
    expect(unknownPlaceholders('Hi {{name}} {{ nme }} {{1}}', '{{foo}} {{nme}}')).toEqual(['nme', 'foo'])
  })
  it('keeps triggers on an email template and allows a 200 character subject', async () => {
    const { upsertTemplate, validateTemplate, BLANK_API, MAX_TEMPLATE_SUBJECT } = await import('./templates')
    const input = { name: 'Visit mail', channel: 'email' as const, subject: 's'.repeat(200), body: 'Hello {{name}}', api: BLANK_API, triggers: [{ id: 't1', kind: 'new_lead' as const, source: '' }] }
    expect(MAX_TEMPLATE_SUBJECT).toBe(200)
    expect(validateTemplate(input, [])).toEqual({})
    expect(validateTemplate({ ...input, subject: 's'.repeat(201) }, []).subject).toMatch(/200/)
    const doc = upsertTemplate({ templates: [], whatsapp: { provider: 'meta', senderPhone: '' } }, 'e1', input, 'Admin')
    expect(doc.templates[0].triggers).toHaveLength(1)
  })
})

describe('header, footer and buttons', () => {
  it('validates the new fields', async () => {
    const { validateExtras } = await import('./templates')
    expect(validateExtras({})).toEqual({})
    expect(validateExtras({ header: { type: 'text', text: 'h'.repeat(61) } }).header).toMatch(/60/)
    expect(validateExtras({ header: { type: 'image', mediaUrl: 'http://x' } }).header).toMatch(/https/)
    expect(validateExtras({ footer: 'f'.repeat(61) }).footer).toMatch(/60/)
    const q = (label: string) => ({ type: 'quick_reply' as const, label, value: '' })
    expect(validateExtras({ buttons: [q('a'), q('b'), q('c'), q('d')] }).buttons).toMatch(/3/)
    expect(validateExtras({ buttons: [q('x'.repeat(26))] }).buttons).toMatch(/25/)
    expect(validateExtras({ buttons: [q('a'), { type: 'url', label: 'b', value: 'https://x.com' }] })).toEqual({})
    expect(validateExtras({ buttons: [q('a'), { type: 'url', label: 'b', value: 'https://x.com' }, q('c')] }).buttons).toMatch(/together/)
    const u = (n: number) => ({ type: 'url' as const, label: `u${n}`, value: 'https://x.com' })
    expect(validateExtras({ buttons: [u(1), u(2), u(3)] }).buttons).toMatch(/2 URL/)
    expect(validateExtras({ buttons: [u(1), u(2)] })).toEqual({})
  })
  it('keeps the fields through the remote round trip and drops bad ones', async () => {
    const { TEMPLATES_SPEC } = await import('./templates')
    const raw = { templates: [{ id: 't1', name: 'W', channel: 'whatsapp', body: 'Hi {{name}} there', header: { type: 'text', text: 'Hello' }, footer: 'Foot', buttons: [{ type: 'quick_reply', label: 'Yes' }, { type: 'bogus', label: 'x' }], samples: ['A'] }] }
    const t = TEMPLATES_SPEC.fromRemote(raw).templates[0]
    expect(t.header).toEqual({ type: 'text', text: 'Hello' })
    expect(t.footer).toBe('Foot')
    expect(t.buttons).toEqual([{ type: 'quick_reply', label: 'Yes', value: '' }])
    expect(t.samples).toEqual(['A'])
  })
})

describe('C1 template model v2', () => {
  it('keeps a location header and a quick reply bot step id, drops bad ids', async () => {
    const { cleanExtras, validateExtras } = await import('./templates')
    const out = cleanExtras({ header: { type: 'location', text: 'x', mediaUrl: 'y' }, buttons: [{ type: 'quick_reply', label: 'Info', value: 'info' }, { type: 'quick_reply', label: 'Bad', value: 'Has Space' }, { type: 'url', label: 'Map', value: 'https://maps.example.com/a' }] })
    expect(out.header).toEqual({ type: 'location' })
    expect(out.buttons?.map(b => b.value)).toEqual(['info', '', 'https://maps.example.com/a'])
    expect(validateExtras({ header: { type: 'location' } })).toEqual({})
    expect(validateExtras({ buttons: [{ type: 'quick_reply', label: 'x', value: 'Has Space' }] }).buttons).toMatch(/bot step/)
  })
  it('applies the button rule: 3 quick replies, 2 URL, 1 phone, 10 in all', async () => {
    const { buttonRuleError } = await import('./templates')
    const b = (type: 'quick_reply' | 'url' | 'phone', n: number) => Array.from({ length: n }, (_, i) => ({ type, label: `${type}${i}`, value: '' }))
    expect(buttonRuleError([...b('quick_reply', 3), ...b('url', 2), ...b('phone', 1)])).toBe('')
    expect(buttonRuleError([...b('url', 2), ...b('phone', 1), ...b('quick_reply', 3)])).toBe('')
    expect(buttonRuleError(b('phone', 2))).toMatch(/1 phone/)
    expect(buttonRuleError(b('quick_reply', 4))).toMatch(/3 quick/)
    expect(buttonRuleError([...b('quick_reply', 1), ...b('url', 1), ...b('quick_reply', 1)])).toMatch(/together/)
  })
  it('loads a missed_call trigger and old documents unchanged', async () => {
    const { TEMPLATES_SPEC } = await import('./templates')
    const t = TEMPLATES_SPEC.fromRemote({ templates: [{ id: 't', name: 'M', channel: 'whatsapp', body: 'Hi {{name}} x', triggers: [{ id: 'a', kind: 'missed_call' }], buttons: [{ type: 'quick_reply', label: 'Old' }] }] }).templates[0]
    expect(t.triggers).toEqual([{ id: 'a', kind: 'missed_call' }])
    expect(t.buttons).toEqual([{ type: 'quick_reply', label: 'Old', value: '' }])
  })
})
