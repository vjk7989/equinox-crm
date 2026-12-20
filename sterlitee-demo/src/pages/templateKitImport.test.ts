import { describe, expect, it } from 'vitest'
import { applyKit, parseKit, planKit } from '../crm/templateKit'
import { DEFAULT_WHATSAPP_CONFIG, type Template, type TemplatesDoc } from '../crm/templates'

const HEAD = 'channel,name,category,language,subject,body,samples,header_type,header_text,header_media_url,footer,buttons,triggers'
const kit = (...lines: string[]) => parseKit([HEAD, ...lines].join('\n'), 'csv').valid
const existing: Template = { id: 'tpl-1', name: 'welcome_visit', channel: 'whatsapp', body: 'old', updatedBy: 'x', updatedAt: 1, api: { enabled: true, name: 'welcome_visit', language: 'en', category: 'Utility' }, triggers: [{ id: 'old', kind: 'cp_registration' }] }
const doc = (templates: Template[]): TemplatesDoc => ({ templates, whatsapp: DEFAULT_WHATSAPP_CONFIG })
const WA = 'whatsapp,welcome_visit,utility,en,,"Hi {{1}}, welcome to {{2}} today",A|B,none,,,,,'

describe('kit import plan', () => {
  it('marks rows new and update', () => {
    const plan = planKit(kit(WA, 'email,visit_mail,utility,en,Subject,"Hello {{name}}",,,,,,,'), doc([existing]).templates)
    expect(plan.map(row => row.action)).toEqual(['update', 'new'])
    expect(plan[0].id).toBe('tpl-1')
    expect(plan[0].input.api.enabled).toBe(true)
    expect(plan[0].input.triggers).toEqual(existing.triggers)
  })
  it('applies new and updated templates in one pass', () => {
    const plan = planKit(kit(WA, 'email,visit_mail,utility,en,Subject,"Hello {{name}}",,,,,,,new_lead:'), [existing])
    const next = applyKit(doc([existing]), plan, 'Admin')
    expect(next.templates).toHaveLength(2)
    expect(next.templates[0].body).toContain('welcome to')
    expect(next.templates[1].triggers).toEqual([{ id: 'trg-kit-1', kind: 'new_lead', source: '' }])
  })
  it('turns trigger values into triggers and rejects bad ones', () => {
    const ok = planKit(kit('whatsapp,t_one,utility,en,,"Hi {{1}}, hello there {{2}} ok",A|B,none,,,,,site_visit:scheduled; site_visit:24; payment_due:3; payment_due:overdue; status:Lost'), [])[0]
    expect(ok.action).toBe('new')
    expect(ok.input.triggers.map(t => t.kind)).toEqual(['site_visit', 'site_visit', 'payment_due', 'payment_due'])
    expect(ok.notes.join()).toMatch(/Status triggers/)
    const bad = planKit(kit('whatsapp,t_two,utility,en,,"Hi {{1}}, hello there {{2}} ok",A|B,none,,,,,site_visit:soon; new_lead:Nowhere'), [])[0]
    expect(bad.action).toBe('invalid')
    expect(bad.errors).toHaveLength(2)
  })
  it('prefixes a digit-leading WhatsApp name with t_ and says so', () => {
    const plan = planKit(kit('whatsapp,1bad,utility,en,,"Hi {{1}}, hello there {{2}} ok",A|B,none,,,,,'), [])
    expect(plan[0].action).toBe('new')
    expect(plan[0].input.name).toBe('t_1bad')
    expect(plan[0].input.api.name).toBe('t_1bad')
    expect(plan[0].notes.join()).toMatch(/t_1bad/)
    expect(applyKit(doc([]), plan, 'Admin').templates).toHaveLength(1)
  })
  it('carries header, footer, buttons and samples into the template', () => {
    const plan = planKit(kit('whatsapp,t_three,utility,en,,"Hi {{1}}, hello there {{2}} ok",A|B,text,Hello,,Footer,Yes|No,'), [])
    expect(plan[0].notes).toEqual([])
    const saved = applyKit(doc([]), plan, 'Admin').templates[0]
    expect(saved.header).toEqual({ type: 'text', text: 'Hello' })
    expect(saved.footer).toBe('Footer')
    expect(saved.buttons?.map(button => button.label)).toEqual(['Yes', 'No'])
    expect(saved.samples).toEqual(['A', 'B'])
  })
  it('warns that media headers cannot be submitted yet', () => {
    const plan = planKit(kit('whatsapp,t_img,utility,en,,"Hi {{1}}, hello there {{2}} ok",A|B,image,,https://x.com/a.png,,,'), [])
    expect(plan[0].notes.join()).toMatch(/Image headers: upload in WhatsApp Manager/)
  })
})

describe('bulk submit skipping', () => {
  it('skips templates Meta already has', async () => {
    const { skipSubmit } = await import('../crm/templateKit')
    expect([skipSubmit('APPROVED'), skipSubmit('pending'), skipSubmit('REJECTED'), skipSubmit('')]).toEqual([true, true, false, false])
  })
})
