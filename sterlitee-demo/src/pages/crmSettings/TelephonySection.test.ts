import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({ doc: vi.fn(), getDoc: vi.fn(() => Promise.resolve({ data: () => ({}) })), setDoc: vi.fn() }))
vi.mock('../../firebase', () => ({ db: {} }))

const { TelephonySection, problems, webhookUrl, agentNumber } = await import('./TelephonySection')
const { DEFAULT_CRM_SETTINGS, DEFAULT_TELEPHONY } = await import('../../crm/crmSettings')

const people = [{ email: 'a@x.com', name: 'Asha' }, { email: 'b@x.com', name: 'Ravi' }]

describe('TelephonySection', () => {
  it('builds the webhook URL with the key or a placeholder', () => {
    expect(webhookUrl('k1')).toBe('https://asia-south1-regal-park-crm.cloudfunctions.net/mcubeEvent?key=k1')
    expect(webhookUrl('')).toContain('?key=<key>')
  })

  it('normalises agent numbers like the server and requires a 6-9 mobile', () => {
    for (const raw of ['9876543210', '+91 98765-43210', '919876543210', '09876543210', '98765 43210']) expect(agentNumber(raw)).toEqual({ number: '9876543210' })
    for (const raw of ['1234567890', '987654321', '98765432101', 'abcdefghij', '']) expect(agentNumber(raw)).toHaveProperty('error')
  })

  it('flags malformed and duplicate numbers and an empty enabled setup', () => {
    expect(problems(DEFAULT_TELEPHONY, people)).toEqual([])
    expect(problems({ ...DEFAULT_TELEPHONY, enabled: true }, people)).toHaveLength(1)
    expect(problems({ ...DEFAULT_TELEPHONY, agents: { 'a@x.com': '123' } }, people)).toEqual(['Asha: Enter a 10-digit mobile number starting 6-9'])
    expect(problems({ ...DEFAULT_TELEPHONY, agents: { 'a@x.com': '9876543210', 'b@x.com': '9876543210' } }, people)).toEqual(['Ravi: this number is already used by someone else'])
    expect(problems({ ...DEFAULT_TELEPHONY, missedCallTask: { enabled: true, dueInHours: 0 } }, people)).toHaveLength(1)
  })

  it('renders a number input per person, the webhook text and the secret note', () => {
    const settings = { ...DEFAULT_CRM_SETTINGS, telephony: { ...DEFAULT_TELEPHONY, agents: { 'a@x.com': '9876543210' } } }
    const html = renderToStaticMarkup(createElement(TelephonySection, { settings, save: () => undefined, notify: () => undefined, roles: [], people }))
    expect(html).toContain('Asha (a@x.com)')
    expect(renderToStaticMarkup(createElement(TelephonySection, { settings: { ...settings, telephony: { ...settings.telephony, agents: { 'a@x.com': '123' } } }, save: () => undefined, notify: () => undefined, roles: [], people }))).toContain('starting 6-9')
    expect(html).toContain('value="9876543210"')
    expect(html).toContain('Ravi (b@x.com)')
    expect(html).toContain('mcubeEvent?key=&lt;key&gt;')
    expect(html).toContain('MCUBE_TOKEN')
    expect(html).toContain('Save key')
    expect(html).toContain('Generate random')
  })
})
