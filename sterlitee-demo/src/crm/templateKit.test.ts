import { describe, expect, it } from 'vitest'
import { parseCsv, parseKit, SAMPLE_KIT_CSV } from './templateKit'

const HEAD = 'channel,name,category,language,subject,body,samples,header_type,header_text,header_media_url,footer,buttons,triggers'
const wa = (over: Record<string, string> = {}) => {
  const row = { channel: 'whatsapp', name: 'hello_1', category: 'utility', language: 'en', subject: '', body: 'Hi {{1}}, welcome to {{2}} today', samples: 'A|B', header_type: 'none', header_text: '', header_media_url: '', footer: '', buttons: '', triggers: '', ...over }
  return Object.values(row).map(cell => `"${cell.replace(/"/g, '""')}"`).join(',')
}
const errorsOf = (line: string) => parseKit(`${HEAD}\n${line}`, 'csv').invalid[0]?.errors ?? []

describe('parseKit', () => {
  it('accepts the sample CSV', () => {
    const result = parseKit(SAMPLE_KIT_CSV, 'csv')
    expect(result.invalid).toEqual([])
    expect(result.valid).toHaveLength(3)
    expect(result.valid[1].template.body).toContain('नमस्ते')
    expect(result.valid[0].template.buttons.map(b => b.type)).toEqual(['quick_reply', 'quick_reply'])
  })
  it('handles BOM, CRLF and quoted commas/newlines', () => {
    const text = `\ufeff${HEAD}\r\n${wa({ body: 'Hi {{1}}, hello,\nthere {{2}} ok', header_type: 'none' })}\r\n`
    const result = parseKit(text, 'csv')
    expect(result.invalid).toEqual([])
    expect(result.valid[0].template.body).toBe('Hi {{1}}, hello,\nthere {{2}} ok')
  })
  it('parseCsv keeps Kannada and doubled quotes', () => {
    expect(parseCsv('a,b\n"ಕನ್ನಡ ""x""",2')).toEqual([['a', 'b'], ['ಕನ್ನಡ "x"', '2']])
  })
  it('enforces Meta name and lengths', () => {
    expect(errorsOf(wa({ name: 'Bad-Name' }))[0]).toMatch(/Name/)
    expect(errorsOf(wa({ body: `Hi {{1}} ${'x'.repeat(1030)} {{2}} end` })).join()).toMatch(/1024/)
    expect(errorsOf(wa({ header_type: 'text', header_text: 'h'.repeat(61) })).join()).toMatch(/Header text/)
    expect(errorsOf(wa({ footer: 'f'.repeat(61) })).join()).toMatch(/Footer/)
    expect(errorsOf(wa({ buttons: 'b'.repeat(26) })).join()).toMatch(/25/)
  })
  it('enforces variable rules', () => {
    expect(errorsOf(wa({ body: '{{1}} starts here and {{2}} ok', samples: 'A|B' })).join()).toMatch(/start or end/)
    expect(errorsOf(wa({ body: 'Hi {{2}} then {{1}} ok', samples: 'A|B' })).join()).toMatch(/1..n/)
    expect(errorsOf(wa({ samples: 'A' })).join()).toMatch(/sample/)
    expect(errorsOf(wa({ body: 'Hi {{1}} and {{1}} ok', samples: 'A' }))).toEqual([])
  })
  it('enforces button counts', () => {
    expect(errorsOf(wa({ buttons: 'a|b|c|d' })).join()).toMatch(/3/)
    expect(errorsOf(wa({ buttons: 'a=https://x.com|b=https://y.com|c=https://z.com' })).join()).toMatch(/2 URL/)
    expect(errorsOf(wa({ buttons: 'a|b=https://x.com|c' })).join()).toMatch(/together/)
  })
  it('reports row numbers and keeps valid rows', () => {
    const result = parseKit(`${HEAD}\n${wa()}\n${wa({ name: 'BAD' })}`, 'csv')
    expect(result.valid.map(v => v.row)).toEqual([1])
    expect(result.invalid.map(v => v.row)).toEqual([2])
  })
  it('flags duplicates, bad triggers and bad email subject', () => {
    expect(parseKit(`${HEAD}\n${wa()}\n${wa()}`, 'csv').invalid[0].errors.join()).toMatch(/Duplicate/)
    expect(errorsOf(wa({ triggers: 'nope:x' })).join()).toMatch(/trigger/)
    expect(errorsOf(wa({ channel: 'email', subject: '' })).join()).toMatch(/Subject/)
    expect(errorsOf(wa({ channel: 'email', subject: 's'.repeat(201) })).join()).toMatch(/200/)
  })
  it('reads JSON', () => {
    const json = JSON.stringify([{ channel: 'whatsapp', name: 'j_one', body: 'Hi {{1}} welcome to {{2}} now', samples: ['A', 'B'], buttons: ['Yes', 'No'], triggers: 'new_lead:Website; status:Lost' }])
    const result = parseKit(json, 'json')
    expect(result.invalid).toEqual([])
    expect(result.valid[0].template.triggers).toEqual([{ event: 'new_lead', value: 'Website' }, { event: 'status', value: 'Lost' }])
    expect(parseKit('{', 'json').invalid[0].errors[0]).toMatch(/JSON/)
  })
})

describe('C1 kit v2', () => {
  it('reads qr:Label=nodeId, a location header and a missed_call trigger', () => {
    const line = wa({ header_type: 'location', buttons: 'qr:Explore=info|qr:Call me=call|Map=https://maps.example.com/x', triggers: 'missed_call' })
    const r = parseKit(`${HEAD}\n${line}`, 'csv')
    expect(r.invalid).toEqual([])
    expect(r.valid[0].template.headerType).toBe('location')
    expect(r.valid[0].template.buttons.map(b => [b.type, b.value])).toEqual([['quick_reply', 'info'], ['quick_reply', 'call'], ['url', 'https://maps.example.com/x']])
    expect(r.valid[0].template.triggers).toEqual([{ event: 'missed_call', value: '' }])
    expect(errorsOf(wa({ buttons: 'qr:Bad=Not An Id' })).join()).toMatch(/bot step/)
  })
})

describe('C2 docs/wa-flow-v2-kit.csv', () => {
  it('imports with no errors: 8 WhatsApp and 8 email templates, all new', async () => {
    const { readFileSync } = await import('node:fs')
    const { planKit } = await import('./templateKit')
    const text = readFileSync(new URL('../../docs/wa-flow-v2-kit.csv', import.meta.url), 'utf8')
    const { valid, invalid } = parseKit(text, 'csv')
    expect(invalid).toEqual([])
    expect(valid.filter(row => row.template.channel === 'whatsapp')).toHaveLength(8)
    expect(valid.filter(row => row.template.channel === 'email')).toHaveLength(8)
    const plan = planKit(valid, [])
    expect(plan.filter(row => row.action !== 'new').map(row => [row.template.name, row.errors])).toEqual([])
    expect(valid.every(row => row.template.footer === 'K-RERA: PRM/KA/RERA/XXXX' || row.template.channel === 'email')).toBe(true)
    expect(valid.filter(row => row.template.channel === 'email').every(row => row.template.body.endsWith('K-RERA: PRM/KA/RERA/XXXX'))).toBe(true)
    expect(plan.filter(row => row.template.channel === 'whatsapp').flatMap(row => row.notes)).toEqual([])
  })
})
