import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BLANK_API, type TemplateInput } from '../crm/templates'
import { WhatsAppExtras } from './WhatsAppExtras'

const base: TemplateInput = { name: 'T', channel: 'whatsapp', subject: '', body: 'Hi {{name}} x', api: BLANK_API, triggers: [] }
const html = (input: Partial<TemplateInput>, errors: Record<string, string> = {}) => renderToStaticMarkup(createElement(WhatsAppExtras, { input: { ...base, ...input }, errors, readOnly: false, botSteps: [{ id: 'info', title: 'More info' }, { id: 'call', title: 'Schedule a call' }], onChange: () => undefined }))

describe('WhatsAppExtras', () => {
  it('offers a Location header and no longer tells admins to upload in WhatsApp Manager', () => {
    const out = html({ header: { type: 'image', mediaUrl: 'https://x.com/a.png' } })
    expect(out).toContain('>Location<')
    expect(out).not.toMatch(/upload in WhatsApp Manager/)
    expect(html({ header: { type: 'location' } })).toMatch(/experience centre in the WhatsApp bot settings/)
  })
  it('a quick reply picks a bot step; link and phone buttons take a value', () => {
    const out = html({ buttons: [{ type: 'quick_reply', label: 'Info', value: 'info' }, { type: 'url', label: 'Map', value: 'https://m.example.com' }] })
    expect(out).toMatch(/Button 1 opens bot step/)
    expect(out).toContain('<option value="info" selected="">More info</option>')
    expect(out).toContain('Main menu')
    expect(out).toMatch(/aria-label="Button 2 link"/)
  })
  it('keeps a step id that is no longer in the bot visible', () => {
    expect(html({ buttons: [{ type: 'quick_reply', label: 'Old', value: 'gone' }] })).toContain('gone (not in the bot)')
  })
  it('shows the button rule error', () => {
    const b = (n: number) => Array.from({ length: n }, (_, i) => ({ type: 'quick_reply' as const, label: `b${i}`, value: '' }))
    expect(html({ buttons: b(4) })).toMatch(/At most 3 quick-reply/)
  })
})
