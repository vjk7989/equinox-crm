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
    const plan = planKit(kit('whatsapp,t_three,utility,en,,"Hi {{first_name}}, hello there {{project}} ok",A|B,text,Hello,,Footer,Yes|No,'), [])
    expect(plan[0].notes).toEqual([])
    const saved = applyKit(doc([]), plan, 'Admin').templates[0]
    expect(saved.header).toEqual({ type: 'text', text: 'Hello' })
    expect(saved.footer).toBe('Footer')
    expect(saved.buttons?.map(button => button.label)).toEqual(['Yes', 'No'])
    expect(saved.samples).toEqual(['A', 'B'])
  })
  it('warns only about video headers, which cannot be submitted yet', () => {
    const row = (type: string, url: string) => planKit(kit(`whatsapp,t_img,utility,en,,"Hi {{1}}, hello there {{2}} ok",A|B,${type},,${url},,,`), [])[0]
    expect(row('video', 'https://x.com/a.mp4').notes.join()).toMatch(/Video headers: upload in WhatsApp Manager/)
    expect(row('image', 'https://x.com/a.png').notes.join()).not.toMatch(/upload in WhatsApp Manager/)
    expect(row('document', 'https://x.com/a.pdf').notes.join()).not.toMatch(/upload in WhatsApp Manager/)
  })
})

describe('bulk submit skipping', () => {
  it('skips templates Meta already has', async () => {
    const { skipSubmit } = await import('../crm/templateKit')
    expect([skipSubmit('APPROVED'), skipSubmit('pending'), skipSubmit('REJECTED'), skipSubmit('')]).toEqual([true, true, false, false])
  })
})

describe('fields column, keep and clear, numbered variables', () => {
  const FHEAD = 'channel,name,category,language,subject,body,samples,fields,header_type,header_text,header_media_url,footer,buttons,triggers'
  const fkit = (...lines: string[]) => parseKit([FHEAD, ...lines].join('\n'), 'csv')
  it('turns {{1}} into the named CRM fields', () => {
    const { valid, invalid } = fkit('whatsapp,named_one,utility,en,,"Hi {{1}}, welcome to {{2}} today",,first_name|project,,,,,,')
    expect(invalid).toEqual([])
    expect(valid[0].template.body).toBe('Hi {{first_name}}, welcome to {{project}} today')
    expect(planKit(valid, [])[0].notes).toEqual([])
  })
  it('rejects a fields column with the wrong count or an unknown field', () => {
    expect(fkit('whatsapp,named_one,utility,en,,"Hi {{1}}, welcome to {{2}} today",,first_name,,,,,,').invalid[0].errors.join()).toMatch(/needs 2 names/)
    expect(fkit('whatsapp,named_one,utility,en,,"Hi {{1}}, welcome to {{2}} today",,first_name|nope,,,,,,').invalid[0].errors.join()).toMatch(/Unknown CRM field/)
  })
  it('keeps numbered variables without fields and says triggers will not use them', () => {
    const plan = planKit(fkit('whatsapp,num_one,utility,en,,"Hi {{1}}, welcome to {{2}} today",A|B,,,,,,,').valid, [])
    expect(plan[0].notes.join()).toMatch(/Manual send only/)
  })
  it('an update keeps blank cells and clears (none)', () => {
    const base = { ...existing, header: { type: 'text' as const, text: 'Old' }, footer: 'Old footer', buttons: [{ type: 'quick_reply' as const, label: 'Yes', value: '' }] }
    const body = '"Hi {{first_name}}, welcome to {{project}} today"'
    const keep = planKit(fkit(`whatsapp,welcome_visit,utility,en,,${body},,,,,,,,`).valid, [base])[0]
    expect(keep.action).toBe('update')
    expect(keep.input.footer).toBe('Old footer')
    expect(keep.input.buttons).toEqual(base.buttons)
    expect(keep.input.header).toEqual(base.header)
    expect(keep.input.triggers).toEqual(base.triggers)
    const clear = planKit(fkit(`whatsapp,welcome_visit,utility,en,,${body},,,none,,,(none),(none),(none)`).valid, [base])[0]
    expect(clear.input.footer).toBeUndefined()
    expect(clear.input.buttons).toBeUndefined()
    expect(clear.input.header).toBeUndefined()
    expect(clear.input.triggers).toEqual([])
  })
  it('rejects URLs with no host or with spaces', async () => {
    const { isHttpUrl } = await import('../crm/templates')
    expect([isHttpUrl('https://a.com/x'), isHttpUrl('https://'), isHttpUrl('https://a b.com'), isHttpUrl('ftp://a.com'), isHttpUrl('a.com')]).toEqual([true, false, false, false, false])
  })
})
