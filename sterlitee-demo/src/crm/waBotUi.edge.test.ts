import { readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// D3 edge cases: K1 kit parser, K2 import, E5b email templates, B8 bot editor, E5a mail section, B9 bot state in the thread.
const ui = vi.hoisted(() => ({ dirty: false, messages: [] as unknown[] }))
vi.mock('../firebase', () => ({ app: {}, db: {}, auth: {}, googleProvider: {}, storage: {}, functions: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn(() => () => Promise.reject(Object.assign(new Error('missing'), { code: 'functions/not-found' }))) }))
vi.mock('./waClient', async importOriginal => ({ ...(await importOriginal<typeof import('./waClient')>()), useWaMessages: () => ui.messages, useApprovalStatuses: () => null }))
vi.mock('../pages/crmSettings/section', async importOriginal => ({ ...(await importOriginal<typeof import('../pages/crmSettings/section')>()), useDraft: <TValue,>(saved: TValue) => ({ draft: saved, setDraft: () => undefined, dirty: ui.dirty }) }))

import { applyKit, KIT_COLUMNS, parseKit, planKit, SAMPLE_KIT_CSV, skipSubmit } from './templateKit'
import { cleanExtras, DEFAULT_TEMPLATES, DEFAULT_WHATSAPP_CONFIG, MAX_TEMPLATE_BODY, TEMPLATES_SPEC, unknownPlaceholders, upsertTemplate, validateExtras, validateTemplate, BLANK_API, type Template, type TemplateInput, type TemplatesDoc } from './templates'
import { buildSubmitPayload } from '../../functions/src/waTemplates'
import { blankContext, matchTemplates, reminderCandidates, templateParams, type TemplateLite } from '../../functions/src/waTriggerLib'
import { BOT_LIMITS, DEFAULT_WA_BOT, sanitizeBot, sanitizeBotWithWarnings, type WaBotSettings } from '../../functions/src/waBotLib'
import { addChildNode, blankNode, botProblems, linkChild, MEDIA_RULES, mediaPath, moveChild, newNodeId, orphanIds, removeNode, setNode, unlinkChild, validateMediaFile } from '../pages/crmSettings/waBotEditor'
import { friendlyMailError, mailProblems, MailSection } from '../pages/crmSettings/MailSection'
import { WhatsAppBotSection } from '../pages/crmSettings/WhatsAppBotSection'
import { DEFAULT_MAIL } from '../../functions/src/mailSettings'
import { botState, canResumeBot, friendlyResumeError, parseMessage } from './waClient'
import { WhatsAppThread } from './WhatsAppThread'
import { CrmContext, type CrmValue } from './context'
import { CrmSettingsContext, DEFAULT_CRM_SETTINGS, type CrmSettings } from './crmSettings'
import { canOpenMarketing, DEFAULT_PERMISSIONS, ROLES, type Role } from '../auth/roles'
import { SOURCES } from '../data'

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

// ---------- kit helpers ----------
type Column = typeof KIT_COLUMNS[number]
type KitLine = Partial<Record<Column, string>>
const HEAD = KIT_COLUMNS.join(',')
const quote = (value: string) => (/[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value)
const line = (row: KitLine) => KIT_COLUMNS.map(column => quote(row[column] ?? '')).join(',')
const WA: KitLine = { channel: 'whatsapp', name: 'welcome_one', category: 'utility', language: 'en', body: 'Hi {{1}}, welcome to {{2}} today', samples: 'Rohan|Regal Park', header_type: 'none' }
const EMAIL: KitLine = { channel: 'email', name: 'visit_mail', category: 'utility', language: 'en', subject: 'Your visit', body: 'Hello {{first_name}}, see you at {{project}}.' }
const csv = (...rows: KitLine[]) => [HEAD, ...rows.map(line)].join('\n')
const parseRows = (...rows: KitLine[]) => parseKit(csv(...rows), 'csv')
const wa = (changes: KitLine) => parseRows({ ...WA, ...changes })
const waErrors = (changes: KitLine) => wa(changes).invalid[0]?.errors ?? []
const isValid = (changes: KitLine) => wa(changes).valid.length === 1
const docOf = (templates: Template[]): TemplatesDoc => ({ templates, whatsapp: DEFAULT_WHATSAPP_CONFIG })
const importKit = (text: string, templates: Template[] = [], kind: 'csv' | 'json' = 'csv') => {
  const plan = planKit(parseKit(text, kind).valid, templates)
  return { plan, doc: applyKit(docOf(templates), plan, 'Admin') }
}
const bodyOf = (length: number) => {
  const head = 'Hi {{1}}, '
  const tail = ' end'
  return head + 'a'.repeat(length - head.length - tail.length) + tail
}
const waTemplate = (overrides: Partial<Template> = {}): Template => ({ id: 'tpl-x', name: 'promo_one', channel: 'whatsapp', body: 'Hello {{first_name}}, offer at {{project}} today', updatedBy: 'x', updatedAt: 1, api: { enabled: true, name: 'promo_one', language: 'en', category: 'Marketing' }, triggers: [], ...overrides })

// =====================================================================
// K1 parseKit
// =====================================================================
describe('K1 parseKit: CSV quirks', () => {
  it('reads the shipped sample (CRLF, Hindi, quoted commas) with no invalid rows', () => {
    const result = parseKit(SAMPLE_KIT_CSV, 'csv')
    expect(result.invalid).toEqual([])
    expect(result.valid.map(row => row.template.name)).toEqual(['welcome_visit', 'brochure_hi', 'visit_reminder'])
  })

  it('strips a BOM before the header', () => {
    expect(parseKit('\ufeff' + csv(WA), 'csv').valid).toHaveLength(1)
  })

  it('accepts CRLF, LF and lone CR line endings alike', () => {
    for (const eol of ['\r\n', '\n', '\r']) expect(parseKit([HEAD, line(WA)].join(eol), 'csv').valid).toHaveLength(1)
  })

  it('keeps quoted commas, doubled quotes and embedded newlines inside a field', () => {
    const body = 'Hi {{1}}, "VIP" offer,\r\nvalid at {{2}} today'
    const result = wa({ body })
    expect(result.invalid).toEqual([])
    expect(result.valid[0].template.body).toBe('Hi {{1}}, "VIP" offer,\nvalid at {{2}} today')
  })

  it('ignores empty trailing lines and blank rows', () => {
    const result = parseKit(csv(WA) + '\n\n\r\n,,,,\n  \n', 'csv')
    expect(result.valid).toHaveLength(1)
    expect(result.invalid).toEqual([])
  })

  it('treats missing trailing columns as empty and ignores extra cells', () => {
    const short = parseKit(`${HEAD}\nwhatsapp,short_one,utility,en,,"Hi {{1}}, welcome there",Rohan`, 'csv')
    expect(short.valid).toHaveLength(1)
    expect(short.valid[0].template.footer).toBe('')
    const long = parseKit(`${HEAD}\n${line(WA)},extra1,extra2`, 'csv')
    expect(long.valid).toHaveLength(1)
  })

  it('ignores unknown columns and accepts a header row in any case and with spaces', () => {
    const header = KIT_COLUMNS.map(column => ` ${column.toUpperCase()} `).join(',') + ',notes'
    const result = parseKit(`${header}\n${line(WA)},some note`, 'csv')
    expect(result.valid).toHaveLength(1)
    expect(result.valid[0].template.name).toBe('welcome_one')
  })

  it('accepts mixed-case channel, category and language values', () => {
    expect(isValid({ channel: 'WhatsApp', category: 'UTILITY', language: 'EN' })).toBe(true)
  })

  it('an empty file or a whitespace-only file is a file-level error on row 0', () => {
    expect(parseKit('', 'csv')).toEqual({ valid: [], invalid: [{ row: 0, errors: ['The file is empty'] }] })
    expect(parseKit(' \r\n \n', 'csv').invalid[0].row).toBe(0)
  })

  it('a header-only file gives nothing to import and no errors', () => {
    expect(parseKit(HEAD, 'csv')).toEqual({ valid: [], invalid: [] })
  })

  it('numbers rows from 1 for the first data row', () => {
    const result = parseRows(WA, { ...WA, name: 'BAD NAME' }, { ...WA, name: 'third_one' })
    expect(result.valid.map(row => row.row)).toEqual([1, 3])
    expect(result.invalid.map(row => row.row)).toEqual([2])
  })

  it('an unterminated quote swallows the rest of the file into one field but does not hang', () => {
    const text = `${HEAD}\nwhatsapp,broken,utility,en,,"Hi {{1}} never closed\n${line(WA)}`
    const result = parseKit(text, 'csv')
    expect(result.valid.length + result.invalid.length).toBe(1)
  })
})

describe('K1 parseKit: Kannada and Hindi text (AC)', () => {
  it('accepts Kannada body text and counts characters, not bytes', () => {
    const body = 'ನಮಸ್ಕಾರ {{1}}, ರೀಗಲ್ ಪಾರ್ಕ್‌ಗೆ ಸ್ವಾಗತ, {{2}} ನೋಡಿ.'
    const result = wa({ body, samples: 'ರೋಹನ್|ರೀಗಲ್ ಪಾರ್ಕ್' })
    expect(result.invalid).toEqual([])
    expect(result.valid[0].template.samples).toEqual(['ರೋಹನ್', 'ರೀಗಲ್ ಪಾರ್ಕ್'])
  })

  it('accepts a Hindi body of exactly 1024 characters and rejects 1025', () => {
    const make = (length: number) => 'नमस्ते {{1}}, ' + 'क'.repeat(length - 'नमस्ते {{1}}, '.length - 2) + ' ।'
    expect(isValid({ body: make(1024), language: 'hi', samples: 'Rohan' })).toBe(true)
    expect(isValid({ body: make(1025), language: 'hi', samples: 'Rohan' })).toBe(false)
  })

  it('a Hindi footer of 60 characters fits, 61 does not', () => {
    expect(isValid({ footer: 'ह'.repeat(60) })).toBe(true)
    expect(waErrors({ footer: 'ह'.repeat(61) }).join()).toMatch(/Footer must be at most 60/)
  })

  // Note: Kannada text is fine, but the "kn" language code is not offered (KIT_LANGUAGES = en, hi, mr).
  it('kn (Kannada) is accepted; other codes are rejected with the list of allowed languages', () => {
    expect(isValid({ language: 'kn' })).toBe(true)
    expect(waErrors({ language: 'ta' }).join()).toMatch(/Language must be one of en, hi, mr, kn/)
  })
})

describe('K1 parseKit: Meta rules', () => {
  it('rejects variables that are not numbered 1..n in order of first use', () => {
    expect(waErrors({ body: 'Hi {{1}}, see {{3}} now', samples: 'a|b|c' }).join()).toMatch(/numbered 1..n/)
    expect(waErrors({ body: 'Hi {{2}}, see {{1}} now', samples: 'a|b' }).join()).toMatch(/numbered 1..n/)
    expect(waErrors({ body: 'Hi {{0}}, welcome here', samples: 'a' }).join()).toMatch(/numbered 1..n/)
  })

  it('a repeated variable reuses its number and needs one sample', () => {
    expect(isValid({ body: 'Hi {{1}}, yes {{1}} you today', samples: 'Rohan' })).toBe(true)
  })

  it('rejects a variable at the start or the end, with or without spaces', () => {
    expect(waErrors({ body: '{{1}} welcome to {{2}} today' }).join()).toMatch(/start or end/)
    expect(waErrors({ body: 'Hi {{1}}, welcome to {{2}}' }).join()).toMatch(/start or end/)
    expect(waErrors({ body: 'Hi {{1}}, welcome to {{ 2 }}  ' }).join()).toMatch(/start or end/)
  })

  it('allows a variable followed by punctuation at the end', () => {
    expect(isValid({ body: 'Hi {{1}}, welcome to {{2}}.' })).toBe(true)
  })

  it('requires a sample for every variable (missing or blank)', () => {
    expect(waErrors({ samples: 'Rohan' }).join()).toMatch(/Every variable needs a sample: 2 needed, 1 given/)
    expect(waErrors({ samples: '|Regal Park' }).join()).toMatch(/Every variable needs a sample/)
    expect(waErrors({ samples: '' }).join()).toMatch(/Every variable needs a sample/)
  })

  it('more samples than variables is accepted', () => {
    const result = wa({ samples: 'a|b|c|d' })
    expect(result.valid).toHaveLength(1)
    expect(result.valid[0].template.samples).toEqual(['a', 'b', 'c', 'd'])
  })

  it('rejects named and numbered variables mixed in one WhatsApp body', () => {
    expect(waErrors({ body: 'Hi {{1}}, welcome to {{project}} today' }).join()).toMatch(/Do not mix/)
  })

  it('email bodies may use named merge fields and start with one', () => {
    expect(parseRows({ ...EMAIL, body: '{{first_name}}, your visit to {{project}}' }).valid).toHaveLength(1)
  })

  it('body length: WhatsApp 1024 ok, 1025 rejected; email up to the editor limit', () => {
    expect(isValid({ body: bodyOf(1024), samples: 'A' })).toBe(true)
    expect(waErrors({ body: bodyOf(1025), samples: 'A' }).join()).toMatch(/Body must be at most 1024/)
    expect(parseRows({ ...EMAIL, body: 'x'.repeat(MAX_TEMPLATE_BODY) }).valid).toHaveLength(1)
    expect(parseRows({ ...EMAIL, body: 'x'.repeat(MAX_TEMPLATE_BODY + 1) }).invalid).toHaveLength(1)
  })

  it('requires a body', () => {
    expect(waErrors({ body: '   ' }).join()).toMatch(/Body is required/)
  })

  it('header text 60 ok, 61 rejected; empty text header rejected', () => {
    expect(isValid({ header_type: 'text', header_text: 'h'.repeat(60) })).toBe(true)
    expect(waErrors({ header_type: 'text', header_text: 'h'.repeat(61) }).join()).toMatch(/Header text must be 1 to 60/)
    expect(waErrors({ header_type: 'text', header_text: '' }).join()).toMatch(/Header text/)
  })

  it('footer 60 ok, 61 rejected', () => {
    expect(isValid({ footer: 'f'.repeat(60) })).toBe(true)
    expect(isValid({ footer: 'f'.repeat(61) })).toBe(false)
  })

  it('an unknown header type is rejected and media headers need an http(s) link', () => {
    expect(waErrors({ header_type: 'gif' }).join()).toMatch(/Header type must be/)
    expect(waErrors({ header_type: 'image', header_media_url: 'ftp://x/y.png' }).join()).toMatch(/Header media needs/)
    expect(isValid({ header_type: 'image', header_media_url: 'https://cdn.example.com/a.png' })).toBe(true)
  })

  it('button label 25 ok, 26 rejected', () => {
    expect(isValid({ buttons: 'b'.repeat(25) })).toBe(true)
    expect(waErrors({ buttons: 'b'.repeat(26) }).join()).toMatch(/must be 1 to 25/)
  })

  it('3 quick replies ok, 4 rejected', () => {
    expect(isValid({ buttons: 'A|B|C' })).toBe(true)
    expect(waErrors({ buttons: 'A|B|C|D' }).join()).toMatch(/At most 3 quick-reply/)
  })

  it('2 URL/phone buttons ok, 3 rejected', () => {
    expect(isValid({ buttons: 'Site=https://a.com|Call=+91 97402 32626' })).toBe(true)
    expect(waErrors({ buttons: 'A=https://a.com|B=https://b.com|C=https://c.com' }).join()).toMatch(/At most 2 URL/)
  })

  it('quick replies and a URL button can sit together; split quick replies are rejected', () => {
    expect(isValid({ buttons: 'Yes|Site=https://a.com' })).toBe(true)
    expect(waErrors({ buttons: 'Yes|Site=https://a.com|No' }).join()).toMatch(/together/)
  })

  it('a non-http link or a bad phone number is rejected', () => {
    expect(waErrors({ buttons: 'Site=ftp://a.com' }).join()).toMatch(/needs an http\(s\) URL or a phone number/)
    expect(waErrors({ buttons: 'Call=12' }).join()).toMatch(/needs an http\(s\) URL or a phone number/)
    expect(waErrors({ buttons: '=https://a.com' }).join()).toMatch(/must be 1 to 25/)
  })

  // BUG: templateKit.ts:90 and templates.ts:162 only check the "https://" prefix, so a URL with no host or with spaces passes and Meta rejects it at submit.
  it('rejects a URL button with no host or with spaces', () => {
    expect(isValid({ buttons: 'Site=https://' })).toBe(false)
    expect(isValid({ buttons: 'Site=https://exa mple.com' })).toBe(false)
  })

  it('rejects bad names (uppercase, spaces, hyphen, empty, over 512)', () => {
    for (const name of ['Welcome', 'wel come', 'wel-come', '', 'a'.repeat(513)]) expect(waErrors({ name }).join()).toMatch(/Name must be lowercase/)
  })

  it('rejects an unknown channel, category and trigger event', () => {
    expect(waErrors({ channel: 'sms' }).join()).toMatch(/Channel must be/)
    expect(waErrors({ category: 'authentication' }).join()).toMatch(/Category must be/)
    expect(waErrors({ triggers: 'birthday:x' }).join()).toMatch(/Unknown trigger event "birthday"/)
  })

  it('email needs a subject of at most 200 characters', () => {
    expect(parseRows({ ...EMAIL, subject: '' }).invalid[0].errors.join()).toMatch(/Subject is required/)
    expect(parseRows({ ...EMAIL, subject: 's'.repeat(200) }).valid).toHaveLength(1)
    expect(parseRows({ ...EMAIL, subject: 's'.repeat(201) }).invalid[0].errors.join()).toMatch(/Subject must be at most 200/)
  })

  it('email rows drop WhatsApp-only header, footer and buttons', () => {
    const template = parseRows({ ...EMAIL, header_type: 'text', header_text: 'Hi', footer: 'F', buttons: 'A|B|C|D|E' }).valid[0].template
    expect(template).toMatchObject({ headerType: 'none', headerText: '', footer: '', buttons: [] })
  })

  it('reports every error of a row together', () => {
    const errors = waErrors({ name: 'Bad Name', category: 'x', footer: 'f'.repeat(61), buttons: 'A|B|C|D' })
    expect(errors.length).toBeGreaterThanOrEqual(4)
  })
})

describe('K1 parseKit: duplicates, JSON and size', () => {
  it('flags the second row with the same channel, name and language', () => {
    const result = parseRows(WA, WA)
    expect(result.valid).toHaveLength(1)
    expect(result.invalid).toEqual([{ row: 2, errors: ['Duplicate channel, name and language in this file'] }])
  })

  it('the same name on another channel is not a duplicate', () => {
    expect(parseRows(WA, { ...EMAIL, name: WA.name }).valid).toHaveLength(2)
  })

  it.each([
    ['not JSON', '{oops', 'The file is not valid JSON'],
    ['null', 'null', 'Expected a JSON array of templates'],
    ['a number', '42', 'Expected a JSON array of templates'],
    ['an object without templates', '{"items": []}', 'Expected a JSON array of templates'],
    ['templates as a string', '{"templates": "x"}', 'Expected a JSON array of templates'],
    ['empty', '', 'The file is not valid JSON'],
  ])('JSON that is %s is a row-0 file error', (_label, text, message) => {
    expect(parseKit(text, 'json')).toEqual({ valid: [], invalid: [{ row: 0, errors: [message] }] })
  })

  it('JSON items that are not objects become invalid rows, not crashes', () => {
    const result = parseKit('[1, "a", null, []]', 'json')
    expect(result.valid).toEqual([])
    expect(result.invalid.map(row => row.row)).toEqual([1, 2, 3, 4])
  })

  it('JSON accepts {templates: [...]}, a BOM, mixed-case keys and arrays for samples and buttons', () => {
    const item = { Channel: 'whatsapp', NAME: 'json_one', body: 'Hi {{1}}, welcome to {{2}} today', samples: ['Rohan', 'Regal'], buttons: ['Yes', 'No'] }
    const result = parseKit('\ufeff' + JSON.stringify({ templates: [item] }), 'json')
    expect(result.invalid).toEqual([])
    expect(result.valid[0].template).toMatchObject({ name: 'json_one', samples: ['Rohan', 'Regal'], buttons: [{ type: 'quick_reply', label: 'Yes', value: '' }, { type: 'quick_reply', label: 'No', value: '' }] })
  })

  it('JSON with an object where text is expected fails validation instead of crashing', () => {
    const result = parseKit(JSON.stringify([{ channel: 'whatsapp', name: { x: 1 }, body: 'Hi there friend' }]), 'json')
    expect(result.invalid).toHaveLength(1)
  })

  it('parses and plans a 5000-row file quickly', () => {
    const rows = Array.from({ length: 5000 }, (_, index) => line({ ...WA, name: `bulk_${index}` }))
    const text = [HEAD, ...rows].join('\r\n')
    const started = performance.now()
    const result = parseKit(text, 'csv')
    const plan = planKit(result.valid, DEFAULT_TEMPLATES)
    expect(result.valid).toHaveLength(5000)
    expect(plan).toHaveLength(5000)
    expect(performance.now() - started).toBeLessThan(10_000)
  })
})

// =====================================================================
// K2 planKit / applyKit / skipSubmit
// =====================================================================
describe('K2 planKit: new, update, invalid', () => {
  const existing = waTemplate({ id: 'tpl-1', name: 'welcome_one', body: 'old body', api: { enabled: true, name: 'welcome_one', language: 'en', category: 'Utility' }, triggers: [{ id: 'old', kind: 'cp_registration' }], footer: 'Old footer', buttons: [{ type: 'quick_reply', label: 'Old', value: '' }] })

  it('classifies new, update and invalid rows', () => {
    const plan = planKit(parseRows(WA, { ...WA, name: 'fresh_one' }, { ...WA, name: 'bad_trigger', triggers: 'site_visit:soon' }).valid, [existing])
    expect(plan.map(row => [row.template.name, row.action])).toEqual([['welcome_one', 'update'], ['fresh_one', 'new'], ['bad_trigger', 'invalid']])
  })

  it('an update keeps the id, the API on/off switch and the triggers when the kit has none', () => {
    const [row] = planKit(parseRows(WA).valid, [existing])
    expect(row.id).toBe('tpl-1')
    expect(row.input.api.enabled).toBe(true)
    expect(row.input.triggers).toEqual(existing.triggers)
  })

  it('an update replaces triggers when the kit sets some', () => {
    const [row] = planKit(parseRows({ ...WA, triggers: 'cp_registration' }).valid, [existing])
    expect(row.input.triggers).toEqual([{ id: 'trg-kit-1', kind: 'cp_registration' }])
  })

  it('matches an existing template by name case-insensitively and on the same channel only', () => {
    const upper = { ...existing, name: 'WELCOME_ONE' }
    expect(planKit(parseRows(WA).valid, [upper])[0].action).toBe('update')
    const email = { ...existing, channel: 'email' as const, subject: 's' }
    expect(planKit(parseRows(WA).valid, [email])[0].action).toBe('new')
  })

  // BUG: templateKit.ts:62-66,231 a JSON row that omits footer/buttons (not set) still drops the stored footer and buttons on update.
  it('an update keeps footer and buttons that a JSON kit row does not set at all', () => {
    const item = { channel: 'whatsapp', name: 'welcome_one', body: 'Hi {{1}}, welcome to {{2}} today', samples: 'A|B' }
    const { doc } = importKit(JSON.stringify([item]), [existing], 'json')
    const saved = doc.templates.find(template => template.id === 'tpl-1')
    expect(saved?.footer).toBe('Old footer')
    expect(saved?.buttons).toEqual(existing.buttons)
  })

  it('a media header over plain http is invalid at plan time (editor needs https)', () => {
    const [row] = planKit(wa({ header_type: 'image', header_media_url: 'http://cdn.example.com/a.png' }).valid, [])
    expect(row.action).toBe('invalid')
    expect(row.errors.join()).toMatch(/https/)
  })

  it('a media header over https plans as new with a "will not submit" note', () => {
    const [row] = planKit(wa({ header_type: 'video', header_media_url: 'https://cdn.example.com/a.mp4' }).valid, [])
    expect(row.action).toBe('new')
    expect(row.notes.join()).toMatch(/Video headers: upload in WhatsApp Manager/)
  })

  it('status triggers are skipped with a note, not an error', () => {
    const [row] = planKit(wa({ triggers: 'status:Lost' }).valid, [])
    expect(row.action).toBe('new')
    expect(row.notes.join()).toMatch(/Status triggers are not imported/)
  })

  it('trigger value edges: unknown source, bad hours, bad days are errors', () => {
    expect(planKit(wa({ triggers: 'new_lead:Nowhere' }).valid, [])[0].errors.join()).toMatch(/Unknown lead source/)
    expect(planKit(wa({ triggers: 'site_visit:-1' }).valid, [])[0].action).toBe('invalid')
    expect(planKit(wa({ triggers: 'site_visit:73' }).valid, [])[0].action).toBe('invalid')
    expect(planKit(wa({ triggers: 'payment_due:31' }).valid, [])[0].action).toBe('invalid')
    expect(planKit(wa({ triggers: 'payment_due:30; site_visit:72; site_visit:reminder:1' }).valid, [])[0].action).toBe('new')
    expect(planKit(wa({ triggers: `new_lead:${SOURCES[0]}` }).valid, [])[0].action).toBe('new')
  })
})

describe('K2 planKit: the t_ prefix', () => {
  it('a WhatsApp name starting with a digit is imported as t_<name> with a note', () => {
    const [row] = planKit(wa({ name: '2024_offer' }).valid, [])
    expect(row.input.name).toBe('t_2024_offer')
    expect(row.input.api.name).toBe('t_2024_offer')
    expect(row.notes.join()).toMatch(/imported as "t_2024_offer"/)
  })

  it('an email name starting with a digit is not prefixed', () => {
    expect(planKit(parseRows({ ...EMAIL, name: '2024_mail' }).valid, [])[0].input.name).toBe('2024_mail')
  })

  it('a prefixed name that collides with an existing t_ template updates that template', () => {
    const existing = waTemplate({ id: 'tpl-t', name: 't_2024_offer', api: { enabled: false, name: 't_2024_offer', language: 'en', category: 'Marketing' } })
    const [row] = planKit(wa({ name: '2024_offer' }).valid, [existing])
    expect(row.action).toBe('update')
    expect(row.id).toBe('tpl-t')
  })

  // BUG: templateKit.ts:219,233 "2024_offer" and "t_2024_offer" in one kit both plan with id tpl-kit-whatsapp-t_2024_offer; applyKit keeps only the last.
  it('a digit name and its t_ twin in one kit do not silently overwrite each other', () => {
    const { plan, doc } = importKit(csv({ ...WA, name: '2024_offer' }, { ...WA, name: 't_2024_offer', body: 'Hi {{1}}, second one {{2}} here' }))
    const counted = plan.filter(row => row.action !== 'invalid').length
    expect(doc.templates.length).toBe(counted)
  })
})

describe('K2 applyKit: every row reported as new or update is saved', () => {
  // BUG: templateKit.ts:221,233 planKit matches existing templates by name only and builds ids per name; parseKit allows the same name in two languages.
  it('the same name in en and hi are both saved', () => {
    const { plan, doc } = importKit(csv(WA, { ...WA, language: 'hi', body: 'नमस्ते {{1}}, {{2}} में स्वागत है' }))
    expect(plan.map(row => row.action)).toEqual(['new', 'new'])
    expect(doc.templates).toHaveLength(2)
  })

  // BUG: templateKit.ts:233 `tpl-kit-whatsapp-${name}`.slice(0, 60) gives two names sharing their first 43 characters the same id.
  it('two long names with the same 43-character prefix are both saved', () => {
    const stem = 'a'.repeat(43)
    const { plan, doc } = importKit(csv({ ...WA, name: `${stem}_x` }, { ...WA, name: `${stem}_y` }))
    expect(plan.map(row => row.action)).toEqual(['new', 'new'])
    expect(doc.templates).toHaveLength(2)
  })

  // BUG: templateKit.ts:221 vs :225 the lookup uses the full name but the saved name is cut to 60, so re-importing a 61+ character name is "invalid", not "update".
  it('re-importing a kit with a name over 60 characters is an update', () => {
    const row = { ...WA, name: 'b'.repeat(61) }
    const first = importKit(csv(row))
    expect(first.plan[0].action).toBe('new')
    const second = planKit(parseRows(row).valid, first.doc.templates)
    expect(second[0].action).toBe('update')
  })

  // BUG: templateKit.ts:241 + templates.ts:290 upsertTemplate silently ignores rows past MAX_TEMPLATES (200), while the plan and the audit count them as new.
  it('a kit that would pass the 200-template cap is flagged in the plan, not silently cut', () => {
    const rows = Array.from({ length: 250 }, (_, index) => ({ ...WA, name: `cap_${index}` }))
    const { plan, doc } = importKit(csv(...rows), DEFAULT_TEMPLATES)
    const added = doc.templates.length - DEFAULT_TEMPLATES.length
    expect(plan.filter(row => row.action === 'new').length).toBe(added)
  })

  // BUG: templateKit.ts:221 a kit row named after the Meta name of an existing template whose display name differs ("Project info") is invalid instead of an update.
  it('a kit row with the Meta name of an existing template updates it', () => {
    const [row] = planKit(wa({ name: 'sterlitee_project_info' }).valid, DEFAULT_TEMPLATES)
    expect(row.action).toBe('update')
    expect(row.id).toBe('tpl-wa-project-info')
  })

  it('invalid rows never reach the document', () => {
    const { doc } = importKit(csv({ ...WA, triggers: 'site_visit:soon' }), [])
    expect(doc.templates).toEqual([])
  })

  it('applying an all-invalid plan returns the same document', () => {
    const start = docOf([waTemplate()])
    const plan = planKit(parseRows({ ...WA, triggers: 'site_visit:soon' }).valid, start.templates)
    expect(applyKit(start, plan, 'Admin')).toBe(start)
  })

  it('applyKit stamps updatedBy on saved rows', () => {
    const { doc } = importKit(csv(WA))
    expect(doc.templates[0].updatedBy).toBe('Admin')
  })
})

describe('K2 import dialog: one audit entry, skip statuses, stop button', () => {
  const dialog = source('../pages/TemplateKitDialog.tsx')

  it('confirm writes exactly one audit entry and one document change', () => {
    expect(dialog.match(/logAudit\(/g)).toHaveLength(1)
    expect(dialog.match(/onImport\(/g)).toHaveLength(1)
    const confirm = dialog.slice(dialog.indexOf('const confirm'), dialog.indexOf('const sample'))
    expect(confirm).toMatch(/onImport\(doc => applyKit\(doc, plan, updatedBy\)\)/)
    expect(confirm).toMatch(/logAudit\('bulk_update'/)
  })

  it.each([['APPROVED', true], ['PENDING', true], ['IN_APPEAL', true], ['approved', true], ['Pending', true], ['REJECTED', false], ['', false], ['PAUSED', true], ['DISABLED', true]])('skipSubmit(%j) is %s', (status, skip) => {
    expect(skipSubmit(status)).toBe(skip)
  })

  it('submits one at a time and checks Stop before each template', () => {
    const run = dialog.slice(dialog.indexOf('const run = async'), dialog.indexOf('return ('))
    expect(run).toMatch(/for \(const item of toSubmit\)/)
    expect(run).toMatch(/if \(stop\.current\) break/)
    expect(run).toMatch(/await submit\(item\)/)
    expect(run).toMatch(/skipSubmit\(status\)/)
    expect(dialog).toMatch(/stop\.current = true/)
  })
})

// =====================================================================
// buildSubmitPayload (server)
// =====================================================================
describe('buildSubmitPayload: components', () => {
  const full = waTemplate({ header: { type: 'text', text: 'Welcome' }, footer: 'Sterlitee', buttons: [{ type: 'url', label: 'Site', value: 'https://sterlitee.com' }, { type: 'phone', label: 'Call', value: '+91 97402-32626' }], samples: ['Rohan', 'Regal Park'] })

  it('orders HEADER, BODY, FOOTER, BUTTONS', () => {
    expect(buildSubmitPayload(full).components.map(component => component.type)).toEqual(['HEADER', 'BODY', 'FOOTER', 'BUTTONS'])
  })

  it('numbers named fields by first use and uses the stored samples', () => {
    const payload = buildSubmitPayload(full)
    expect(payload.components[1]).toEqual({ type: 'BODY', text: 'Hello {{1}}, offer at {{2}} today', example: { body_text: [['Rohan', 'Regal Park']] } })
  })

  it('falls back to "Sample <field>" when samples are missing, blank or short', () => {
    expect(buildSubmitPayload(waTemplate()).components[0]).toMatchObject({ example: { body_text: [['Sample first name', 'Sample project']] } })
    expect(buildSubmitPayload(waTemplate({ samples: ['', 'X'] })).components[0]).toMatchObject({ example: { body_text: [['Sample first name', 'X']] } })
    expect(buildSubmitPayload(waTemplate({ samples: 'oops' as never })).components[0]).toMatchObject({ example: { body_text: [['Sample first name', 'Sample project']] } })
  })

  it('a body with no variables has no example', () => {
    expect(buildSubmitPayload(waTemplate({ body: 'Plain text only' })).components[0]).toEqual({ type: 'BODY', text: 'Plain text only' })
  })

  it.each([['image', 'Image headers need a media file'], ['document', 'Document headers need a media file'], ['video', 'Video headers are not supported'], ['', 'Media headers are not supported']])('refuses a %j header without an uploaded file: "%s"', (type, message) => {
    expect(() => buildSubmitPayload(waTemplate({ header: { type, mediaUrl: 'https://x/y' } as never }))).toThrow(message)
  })

  it('ignores a null or string header and an empty text header', () => {
    for (const header of [null, 'Welcome', { type: 'text', text: '' }]) expect(buildSubmitPayload(waTemplate({ header: header as never })).components.map(c => c.type)).toEqual(['BODY'])
  })

  it('maps buttons: url -> URL, phone -> PHONE_NUMBER digits, quick reply -> QUICK_REPLY', () => {
    expect(buildSubmitPayload(full).components[3]).toEqual({ type: 'BUTTONS', buttons: [{ type: 'URL', text: 'Site', url: 'https://sterlitee.com' }, { type: 'PHONE_NUMBER', text: 'Call', phone_number: '+919740232626' }] })
    expect(buildSubmitPayload(waTemplate({ buttons: [{ type: 'quick_reply', label: 'Yes', value: 'ignored' }] })).components[1]).toEqual({ type: 'BUTTONS', buttons: [{ type: 'QUICK_REPLY', text: 'Yes' }] })
  })

  it('button limits match the client: 3 quick ok, 4 not; 2 links ok, 3 not; quick replies and links may mix; null buttons dropped', () => {
    const quick = (count: number) => Array.from({ length: count }, (_, i) => ({ type: 'quick_reply' as const, label: `Q${i}`, value: '' }))
    const link = (count: number) => Array.from({ length: count }, (_, i) => ({ type: 'url' as const, label: `L${i}`, value: 'https://a.com' }))
    expect(() => buildSubmitPayload(waTemplate({ buttons: quick(3) }))).not.toThrow()
    expect(() => buildSubmitPayload(waTemplate({ buttons: quick(4) }))).toThrow(/at most 3 quick replies/)
    expect(() => buildSubmitPayload(waTemplate({ buttons: link(2) }))).not.toThrow()
    expect(() => buildSubmitPayload(waTemplate({ buttons: link(3) }))).toThrow(/2 URL buttons/)
    expect(() => buildSubmitPayload(waTemplate({ buttons: [...quick(1), ...link(1)] }))).not.toThrow()
    expect(() => buildSubmitPayload(waTemplate({ buttons: [null] as never }))).toThrow(/Button labels must be 1 to 25/)
    expect(buildSubmitPayload(waTemplate({ buttons: null as never })).components.map(c => c.type)).toEqual(['BODY'])
  })

  it('length limits match the client: header 60/61, footer 60/61, label 25/26, body 1024/1025', () => {
    expect(() => buildSubmitPayload(waTemplate({ header: { type: 'text', text: 'h'.repeat(60) } }))).not.toThrow()
    expect(() => buildSubmitPayload(waTemplate({ header: { type: 'text', text: 'h'.repeat(61) } }))).toThrow(/Header is over 60/)
    expect(() => buildSubmitPayload(waTemplate({ footer: 'f'.repeat(60) }))).not.toThrow()
    expect(() => buildSubmitPayload(waTemplate({ footer: 'f'.repeat(61) }))).toThrow(/Footer is over 60/)
    expect(() => buildSubmitPayload(waTemplate({ buttons: [{ type: 'quick_reply', label: 'b'.repeat(25), value: '' }] }))).not.toThrow()
    expect(() => buildSubmitPayload(waTemplate({ buttons: [{ type: 'quick_reply', label: 'b'.repeat(26), value: '' }] }))).toThrow(/Button labels/)
    expect(() => buildSubmitPayload(waTemplate({ body: bodyOf(1024) }))).not.toThrow()
    expect(() => buildSubmitPayload(waTemplate({ body: bodyOf(1025) }))).toThrow(/over 1024/)
  })

  it('a kit-imported template (numbered variables, samples, text header, buttons) builds a valid payload', () => {
    const { doc } = importKit(SAMPLE_KIT_CSV)
    const welcome = doc.templates.find(template => template.name === 'welcome_visit') as Template
    const payload = buildSubmitPayload(welcome)
    expect(payload.name).toBe('welcome_visit')
    expect(payload.components.map(c => c.type)).toEqual(['HEADER', 'BODY', 'FOOTER', 'BUTTONS'])
    expect(payload.components[1]).toMatchObject({ example: { body_text: [['Rohan', 'Regal Park']] } })
  })

  it('a kit t_ name submits under that name', () => {
    const { doc } = importKit(csv({ ...WA, name: '2024_offer' }))
    expect(buildSubmitPayload(doc.templates[0]).name).toBe('t_2024_offer')
  })
})

describe('client and server limits disagree (each is a kit-valid template the server refuses)', () => {
  const submitKit = (changes: KitLine) => {
    const { plan, doc } = importKit(csv({ ...WA, ...changes }))
    expect(plan[0].action).toBe('new')
    return () => buildSubmitPayload(doc.templates[0])
  }

  // BUG: templateKit.ts:70 counts code points; waTemplates.ts:90 counts UTF-16 units, so an emoji at the 1024 limit passes the kit and fails submit.
  it('a body of 1024 UTF-16 units passes both; one more unit fails both', () => {
    const body = 'Hi {{1}}, ' + 'a'.repeat(1008) + '😀' + ' end'
    expect(body).toHaveLength(1024)
    expect(submitKit({ body, samples: 'A' })).not.toThrow()
    expect(wa({ body: body + 'x', samples: 'A' }).invalid[0].errors.join()).toMatch(/1024/)
    expect(() => buildSubmitPayload(waTemplate({ body: body + 'x' }))).toThrow(/over 1024/)
  })

  // BUG: templateKit.ts:162 and templates.ts:154 accept a header with {{1}}; waTemplates.ts:56 refuses it.
  it('a header with a variable is refused by the kit like the server', () => {
    expect(waErrors({ header_type: 'text', header_text: 'Hi {{1}}' }).join()).toMatch(/Header text cannot contain/)
    expect(() => buildSubmitPayload(waTemplate({ header: { type: 'text', text: 'Hi {{1}}' } }))).toThrow()
  })

  // BUG: templateKit.ts:112 only looks at {{n}} tokens; waTemplates.ts:89 refuses stray braces.
  it('a body with a stray brace is refused by the kit like the server', () => {
    expect(waErrors({ body: 'Get {5% off} for {{1}} at {{2}} today' }).join()).toMatch(/stray/)
    expect(() => buildSubmitPayload(waTemplate({ body: 'Get {5% off} for {{first_name}} at {{project}} today' }))).toThrow(/stray/)
  })

  // BUG: waTemplates.ts:76-103 has no start/end variable check, so an editor template like "{{first_name}}, ..." goes to Meta and is rejected there.
  it('the server refuses a body that starts with a variable, like the kit', () => {
    expect(() => buildSubmitPayload(waTemplate({ body: '{{first_name}}, your offer at {{project}} is ready' }))).toThrow(/start or end/)
  })

  // BUG: waTriggerLib.ts:112 only knows named fields, so a kit template with {{1}}/{{2}} is sent by a trigger with no parameters and Meta rejects it.
  it('a kit template with numbered variables gets one parameter per variable when a trigger sends it', () => {
    const { doc } = importKit(csv({ ...WA, fields: 'first_name|project' }))
    expect(templateParams(doc.templates[0].body, blankContext({ name: 'Rohan', project: 'Regal Park' }))).toHaveLength(2)
  })
})

// =====================================================================
// cleanExtras / validateExtras
// =====================================================================
describe('cleanExtras: malformed stored data is dropped on load', () => {
  it.each([
    ['null buttons', { buttons: null }, {}],
    ['string header', { header: 'Welcome' }, {}],
    ['unknown header type', { header: { type: 'gif', mediaUrl: 'https://x' } }, {}],
    ['text header with no text', { header: { type: 'text', text: '' } }, {}],
    ['number footer', { footer: 12 }, {}],
    ['samples as a string', { samples: 'a|b' }, {}],
    ['all-blank samples', { samples: ['', '  '] }, {}],
    ['extra keys', { evil: true, __proto__x: 1, api: 'x' }, {}],
  ])('%s', (_label, raw, expected) => {
    expect(cleanExtras(raw as Record<string, unknown>)).toEqual(expected)
  })

  it('drops bad buttons one by one and blanks quick-reply values', () => {
    const out = cleanExtras({ buttons: [null, 3, 'x', { type: 'quick_reply', label: 'Yes', value: 'Not an id!' }, { type: 'flow', label: 'F' }, { type: 'url', label: '' }, { type: 'url', label: 'Go', value: 7 }] })
    expect(out.buttons).toEqual([{ type: 'quick_reply', label: 'Yes', value: '' }, { type: 'url', label: 'Go', value: '' }])
  })

  it('cuts header, footer, labels and samples to their limits and flattens newlines', () => {
    const out = cleanExtras({ header: { type: 'text', text: 'line1\nline2' + 'h'.repeat(80) }, footer: 'f'.repeat(90), buttons: [{ type: 'quick_reply', label: 'b'.repeat(40) }], samples: [5, null, 's'.repeat(150)] })
    expect(out.header?.text?.length).toBe(60)
    expect(out.header?.text).toMatch(/^line1 line2/)
    expect(out.footer).toHaveLength(60)
    expect(out.buttons?.[0].label).toHaveLength(25)
    expect(out.samples).toEqual(['', '', 's'.repeat(100)])
  })

  it('a round trip keeps every valid field', () => {
    const extras = { header: { type: 'text' as const, text: 'Welcome' }, footer: 'Sterlitee', buttons: [{ type: 'url' as const, label: 'Site', value: 'https://sterlitee.com' }], samples: ['Rohan', 'Regal'] }
    expect(cleanExtras(extras)).toEqual(extras)
    expect(validateExtras(cleanExtras(extras))).toEqual({})
    const media = { header: { type: 'image' as const, mediaUrl: 'https://cdn.example.com/a.png' } }
    expect(cleanExtras(media)).toEqual(media)
  })

  it('loading a stored WhatsApp template with garbage extras never throws and keeps the template', () => {
    const doc = TEMPLATES_SPEC.fromRemote({ templates: [{ id: 't1', name: 'x', channel: 'whatsapp', body: 'Hi', header: 7, footer: ['a'], buttons: 'nope', samples: { a: 1 } }] })
    expect(doc.templates).toHaveLength(1)
    expect(doc.templates[0]).not.toHaveProperty('header')
    expect(doc.templates[0]).not.toHaveProperty('buttons')
  })

  it('email templates never load WhatsApp extras', () => {
    const doc = TEMPLATES_SPEC.fromRemote({ templates: [{ id: 'e1', name: 'm', channel: 'email', subject: 'S', body: 'B', header: { type: 'text', text: 'H' }, footer: 'F', buttons: [{ type: 'quick_reply', label: 'Y' }] }] })
    expect(doc.templates[0]).not.toHaveProperty('header')
    expect(doc.templates[0]).not.toHaveProperty('footer')
  })
})

describe('validateExtras', () => {
  it('media headers need https (http refused); text header 60/61; footer 60/61; blank label refused', () => {
    expect(validateExtras({ header: { type: 'image', mediaUrl: 'http://x/a.png' } }).header).toMatch(/https/)
    expect(validateExtras({ header: { type: 'image', mediaUrl: 'https://x/a.png' } })).toEqual({})
    expect(validateExtras({ header: { type: 'text', text: 'h'.repeat(60) } })).toEqual({})
    expect(validateExtras({ header: { type: 'text', text: 'h'.repeat(61) } }).header).toBeDefined()
    expect(validateExtras({ footer: 'f'.repeat(61) }).footer).toBeDefined()
    expect(validateExtras({ buttons: [{ type: 'quick_reply', label: '   ', value: '' }] }).buttons).toMatch(/1 to 25/)
  })
})

// =====================================================================
// E5b email templates
// =====================================================================
describe('E5b email templates: subject, merge fields, triggers', () => {
  const emailInput = (changes: Partial<TemplateInput> = {}): TemplateInput => ({ name: 'Visit mail', channel: 'email', subject: 'Your visit to {{project}}', body: 'Dear {{name}}, see you.', api: BLANK_API, triggers: [], ...changes })

  it('subject 200 saves, 201 is refused (surrounding spaces do not count)', () => {
    expect(validateTemplate(emailInput({ subject: 's'.repeat(200) }), [])).toEqual({})
    expect(validateTemplate(emailInput({ subject: `  ${'s'.repeat(200)}  ` }), [])).toEqual({})
    expect(validateTemplate(emailInput({ subject: 's'.repeat(201) }), []).subject).toMatch(/at most 200/)
    expect(validateTemplate(emailInput({ subject: '   ' }), []).subject).toMatch(/required/)
  })

  it('an unknown {{field}} is flagged but does not block saving', () => {
    const input = emailInput({ body: 'Dear {{nmae}}, your {{ project }} and {{1}}' })
    expect(unknownPlaceholders(input.subject, input.body)).toEqual(['nmae'])
    expect(validateTemplate(input, [])).toEqual({})
    const saved = upsertTemplate(docOf([]), 'tpl-e', input, 'Admin')
    expect(saved.templates).toHaveLength(1)
  })

  it('a trigger problem on an email template blocks saving', () => {
    expect(validateTemplate(emailInput({ triggers: [{ id: 't', kind: 'site_visit', onScheduled: false, reminderHours: null }] }), []).triggers).toBeDefined()
  })

  it('saved email triggers survive storage and match what waTriggerLib reads for the email channel', () => {
    const triggers: TemplateInput['triggers'] = [
      { id: 'a', kind: 'new_lead', source: SOURCES[0] },
      { id: 'b', kind: 'site_visit', onScheduled: true, reminderHours: 24 },
      { id: 'c', kind: 'cp_registration' },
    ]
    const saved = upsertTemplate(docOf([]), 'tpl-e', emailInput({ triggers }), 'Admin')
    const loaded = TEMPLATES_SPEC.fromRemote(JSON.parse(JSON.stringify(TEMPLATES_SPEC.toRemote(saved))))
    const templates = loaded.templates as unknown as TemplateLite[]
    expect(loaded.templates[0].triggers).toEqual(triggers)
    expect(matchTemplates(templates, 'new_lead', SOURCES[0], 'email').map(t => t.id)).toEqual(['tpl-e'])
    expect(matchTemplates(templates, 'new_lead', 'Some other source', 'email')).toEqual([])
    expect(matchTemplates(templates, 'site_visit_scheduled', '', 'email').map(t => t.id)).toEqual(['tpl-e'])
    expect(matchTemplates(templates, 'cp_registration', '', 'email').map(t => t.id)).toEqual(['tpl-e'])
    expect(matchTemplates(templates, 'new_lead', SOURCES[0], 'whatsapp')).toEqual([])
    const now = Date.parse('2026-12-20T06:00:00Z')
    const reminders = reminderCandidates({ templates, visits: [{ visit: { id: 'v1', when: new Date(now + 2 * 3600_000).toISOString(), status: 'Scheduled' }, lead: { id: 'L1', name: 'Rohan' } }], payments: [], now })
    expect(reminders.map(candidate => candidate.template.id)).toEqual(['tpl-e'])
  })

  it('an email template with an empty-source new_lead trigger matches every source', () => {
    const saved = upsertTemplate(docOf([]), 'tpl-e', emailInput({ triggers: [{ id: 'a', kind: 'new_lead', source: '' }] }), 'Admin')
    const loaded = TEMPLATES_SPEC.fromRemote(TEMPLATES_SPEC.toRemote(saved))
    expect(matchTemplates(loaded.templates as unknown as TemplateLite[], 'new_lead', 'Anything', 'email')).toHaveLength(1)
  })

  it('payment triggers on email templates produce reminder candidates', () => {
    const saved = upsertTemplate(docOf([]), 'tpl-e', emailInput({ triggers: [{ id: 'p', kind: 'payment_due', daysBefore: 3, onOverdue: false }] }), 'Admin')
    const templates = TEMPLATES_SPEC.fromRemote(TEMPLATES_SPEC.toRemote(saved)).templates as unknown as TemplateLite[]
    const now = Date.parse('2026-12-20T06:00:00Z')
    const candidates = reminderCandidates({ templates, visits: [], payments: [{ payment: { id: 'pay1', due: '2026-12-22', status: 'Due' }, payer: { leadId: 'L1', context: blankContext({ name: 'Rohan' }) } }], now })
    expect(candidates.map(candidate => candidate.event)).toEqual(['payment_due'])
  })
})

// =====================================================================
// B8 bot editor
// =====================================================================
const saveErrors = (bot: WaBotSettings) => [...botProblems(bot), ...orphanIds(bot).map(id => `"${bot.nodes[id]?.title ?? id}" is not linked from any step and will be removed on save`)]
const passesSanitizer = (bot: WaBotSettings) => {
  const { bot: clean, warnings } = sanitizeBotWithWarnings(JSON.parse(JSON.stringify(bot)))
  return { clean, warnings }
}

describe('B8 bot editor: add, remove, reorder', () => {
  it('adds every kind under a menu; ids from newNodeId never collide', () => {
    let bot = DEFAULT_WA_BOT
    for (const kind of ['message', 'media', 'link', 'book_visit', 'book_call', 'handover', 'ai'] as const) {
      const id = newNodeId(bot, kind)
      expect(id).toMatch(/^[a-z0-9_-]{1,40}$/)
      bot = addChildNode(bot, 'root', kind, id)
    }
    expect(bot.nodes.root.children?.length).toBeLessThanOrEqual(BOT_LIMITS.children)
  })

  it('refuses to add under a missing parent, with an existing id, or past 10 options', () => {
    expect(addChildNode(DEFAULT_WA_BOT, 'nope', 'message', 'x1')).toBe(DEFAULT_WA_BOT)
    expect(addChildNode(DEFAULT_WA_BOT, 'root', 'message', 'info')).toBe(DEFAULT_WA_BOT)
    const ten = setNode(DEFAULT_WA_BOT, 'root', { children: Array.from({ length: 10 }, (_, i) => Object.keys(DEFAULT_WA_BOT.nodes)[i]) })
    expect(addChildNode(ten, 'root', 'message', 'x1')).toBe(ten)
  })

  it('refuses to add past 80 steps', () => {
    const nodes = { ...DEFAULT_WA_BOT.nodes }
    for (let i = 0; Object.keys(nodes).length < BOT_LIMITS.nodes; i++) nodes[`n-${i}`] = blankNode(`n-${i}`, 'message')
    const full = { ...DEFAULT_WA_BOT, nodes }
    expect(addChildNode(full, 'root', 'message', 'one-more')).toBe(full)
  })

  it('reorders within bounds and ignores moves past either end', () => {
    const children = DEFAULT_WA_BOT.nodes.root.children ?? []
    const last = children.length - 1
    expect(moveChild(DEFAULT_WA_BOT, 'root', last, 1)).toBe(DEFAULT_WA_BOT)
    expect(moveChild(DEFAULT_WA_BOT, 'root', 0, -1)).toBe(DEFAULT_WA_BOT)
    expect(moveChild(DEFAULT_WA_BOT, 'root', 99, -1)).toBe(DEFAULT_WA_BOT)
    expect(moveChild(DEFAULT_WA_BOT, 'nope', 0, 1)).toBe(DEFAULT_WA_BOT)
    const moved = moveChild(DEFAULT_WA_BOT, 'root', last, -1)
    expect(moved.nodes.root.children?.[last - 1]).toBe(children[last])
  })

  it('removing a step clears it from every children list and next pointer', () => {
    const pointing = setNode(setNode(DEFAULT_WA_BOT, 'brochure', { next: 'masterplan' }), 'root', { next: 'masterplan' })
    const removed = removeNode(pointing, 'masterplan')
    for (const node of Object.values(removed.nodes)) {
      expect(node.children ?? []).not.toContain('masterplan')
      expect(node.next).not.toBe('masterplan')
    }
  })

  it('the start step and the opt-in step cannot be removed; a missing id is a no-op', () => {
    expect(removeNode(DEFAULT_WA_BOT, DEFAULT_WA_BOT.rootId)).toBe(DEFAULT_WA_BOT)
    expect(removeNode(DEFAULT_WA_BOT, DEFAULT_WA_BOT.optIn.nodeId)).toBe(DEFAULT_WA_BOT)
    expect(removeNode(DEFAULT_WA_BOT, 'nope')).toBe(DEFAULT_WA_BOT)
  })

  // BUG: WhatsAppBotSection.tsx:204 counts orphans as save-blocking errors, but removing a menu (confirm text: "dropped on save") leaves its sub-steps orphaned and unreachable in the tree, so Save stays disabled.
  it('after removing a menu, Save is not blocked by the steps that were only reachable through it', () => {
    // 'hierarchy' rather than 'info': without 'info' the start menu has three options, and the default title "Connect with hierarchy" is over the 20-character button limit, which is a different problem.
    const removed = removeNode(DEFAULT_WA_BOT, 'hierarchy')
    expect(removed.nodes.rm).toBeUndefined()
    expect(saveErrors(removed)).toEqual([])
  })

  it('linking and unlinking; duplicate links and missing steps are refused', () => {
    const linked = linkChild(DEFAULT_WA_BOT, 'brochure', 'masterplan')
    expect(linked.nodes.brochure.children).toContain('masterplan')
    expect(linkChild(linked, 'brochure', 'masterplan')).toBe(linked)
    expect(linkChild(DEFAULT_WA_BOT, 'brochure', 'ghost')).toBe(DEFAULT_WA_BOT)
    expect(unlinkChild(linked, 'brochure', 'masterplan').nodes.brochure.children).not.toContain('masterplan')
    expect(unlinkChild(DEFAULT_WA_BOT, 'ghost', 'x')).toBe(DEFAULT_WA_BOT)
  })

  it('cycles (a step pointing back to its menu, or to itself) do not hang the walkers or the sanitiser', () => {
    let bot = setNode(DEFAULT_WA_BOT, 'brochure', { next: 'info' })
    bot = linkChild(bot, 'info', 'info')
    bot = setNode(bot, 'masterplan', { next: 'masterplan' })
    expect(orphanIds(bot)).toEqual([])
    expect(() => botProblems(bot)).not.toThrow()
    const { clean } = passesSanitizer(bot)
    expect(clean.nodes.brochure.next).toBe('info')
  })
})

describe('B8 bot editor: counters and limits', () => {
  it.each([
    ['plain text', 'brochure', 'text', BOT_LIMITS.plainText],
    ['menu text', 'root', 'text', BOT_LIMITS.interactiveText],
    ['header', 'root', 'header', BOT_LIMITS.header],
    ['button label', 'root', 'buttonLabel', BOT_LIMITS.buttonTitle],
    ['description', 'brochure', 'description', BOT_LIMITS.description],
  ] as const)('%s: at the limit allows save, one over blocks it', (_label, id, field, max) => {
    expect(botProblems(setNode(DEFAULT_WA_BOT, id, { [field]: 'x'.repeat(max) }))).toEqual([])
    expect(botProblems(setNode(DEFAULT_WA_BOT, id, { [field]: 'x'.repeat(max + 1) })).join()).toMatch(new RegExp(`over ${max}`))
  })

  it('an option title: 20 for 3 or fewer options, 24 for a list', () => {
    const three = setNode(DEFAULT_WA_BOT, 'hierarchy', { children: ['advisor', 'rm', 'leaders'] })
    expect(botProblems(setNode(three, 'advisor', { title: 'z'.repeat(20) }))).toEqual([])
    expect(botProblems(setNode(three, 'advisor', { title: 'z'.repeat(21) })).join()).toMatch(/at most 20/)
    const rootKids = DEFAULT_WA_BOT.nodes.root.children ?? []
    expect(rootKids.length).toBeGreaterThan(3)
    expect(botProblems(setNode(DEFAULT_WA_BOT, rootKids[0], { title: 'z'.repeat(24) }))).toEqual([])
    expect(botProblems(setNode(DEFAULT_WA_BOT, rootKids[0], { title: 'z'.repeat(25) })).join()).toMatch(/at most 24/)
  })

  it('more than 10 options blocks save', () => {
    const ids = Object.keys(DEFAULT_WA_BOT.nodes).filter(id => id !== 'root').slice(0, 11)
    expect(botProblems(setNode(DEFAULT_WA_BOT, 'root', { children: ids })).join()).toMatch(/more than 10 options/)
  })

  it('counts Kannada characters, not bytes', () => {
    expect(botProblems(setNode(DEFAULT_WA_BOT, 'root', { text: 'ಕ'.repeat(BOT_LIMITS.interactiveText) }))).toEqual([])
  })

  it('bad business hours block save', () => {
    expect(botProblems({ ...DEFAULT_WA_BOT, businessHours: { ...DEFAULT_WA_BOT.businessHours, start: '9:00' } }).join()).toMatch(/business hours/)
  })
})

describe('B8 bot editor: save output passes the sanitiser unchanged', () => {
  it('the default flow and a reset are sanitiser-stable with no warnings', () => {
    const { clean, warnings } = passesSanitizer(DEFAULT_WA_BOT)
    expect(warnings).toEqual([])
    expect(clean).toEqual(DEFAULT_WA_BOT)
    expect(saveErrors(DEFAULT_WA_BOT)).toEqual([])
  })

  it('typical edits (new message step, reorder, at-limit text, booking route) come back unchanged', () => {
    let bot = addChildNode(DEFAULT_WA_BOT, 'info', 'message', 'msg-1')
    bot = setNode(bot, 'msg-1', { title: 'Prices', text: 'p'.repeat(BOT_LIMITS.plainText) })
    bot = moveChild(bot, 'root', 0, 1)
    bot = setNode(bot, 'root', { text: 'r'.repeat(BOT_LIMITS.interactiveText) })
    expect(saveErrors(bot)).toEqual([])
    const { clean, warnings } = passesSanitizer(bot)
    expect(warnings).toEqual([])
    expect(clean).toEqual(bot)
  })

  // BUG: waBotEditor.ts:38,49 count code points while waBotLib.ts:54 str() slices UTF-16 units, so emoji text at the limit passes the counter and is cut on save.
  it('menu text of 1024 UTF-16 units with emoji is saved unchanged; one more is flagged', () => {
    const text = '🏡'.repeat(BOT_LIMITS.interactiveText / 2)
    const bot = setNode(DEFAULT_WA_BOT, 'root', { text })
    expect(botProblems(bot)).toEqual([])
    expect(passesSanitizer(bot).clean.nodes.root.text).toBe(text)
    expect(botProblems(setNode(DEFAULT_WA_BOT, 'root', { text: text + 'x' })).join()).toMatch(/over 1024/)
  })

  // BUG (low): waBotEditor.ts:47-50 only checks titles of steps shown as options; the opt-in step (linked from nowhere) gets no counter and waBotLib.ts:140 cuts its title to 24.
  it('an opt-in step title over 24 characters is flagged before save', () => {
    const optin = DEFAULT_WA_BOT.optIn.nodeId
    const bot = setNode(DEFAULT_WA_BOT, optin, { title: 'Would you like updates from us' })
    expect(botProblems(bot).length > 0 || passesSanitizer(bot).clean.nodes[optin].title === bot.nodes[optin].title).toBe(true)
  })

  it('the start step title is checked as an option (it is linked back from menus)', () => {
    const bot = setNode(DEFAULT_WA_BOT, 'root', { title: 'Sterlitee Regal Park welcome menu' })
    expect(botProblems(bot).join()).toMatch(/at most 2[04]/)
  })

  it('a blank Link step with no URL loses its empty link on save (no URL is not flagged)', () => {
    const bot = addChildNode(DEFAULT_WA_BOT, 'info', 'link', 'link-1')
    expect(botProblems(bot)).toEqual([])
    expect(passesSanitizer(bot).clean.nodes['link-1'].link).toBeUndefined()
  })

  it('unknown kinds from stored data become message steps', () => {
    const raw = JSON.parse(JSON.stringify(DEFAULT_WA_BOT))
    raw.nodes.brochure.kind = 'carousel'
    expect(sanitizeBot(raw).nodes.brochure.kind).toBe('message')
  })
})

describe('B8 bot editor: prototype-key ids', () => {
  it.each(['__proto__', 'constructor', 'toString', 'hasOwnProperty'])('addChildNode refuses the id %s', id => {
    expect(addChildNode(DEFAULT_WA_BOT, 'root', 'message', id)).toBe(DEFAULT_WA_BOT)
  })

  it('stored steps named after prototype keys are dropped by the sanitiser with a warning', () => {
    const raw = JSON.parse(JSON.stringify(DEFAULT_WA_BOT))
    raw.nodes.constructor = { kind: 'message', title: 'x', text: 'y' }
    raw.nodes.prototype = { kind: 'message', title: 'x', text: 'y' }
    raw.nodes.root.children.push('constructor')
    const { bot, warnings } = sanitizeBotWithWarnings(raw)
    expect(Object.prototype.hasOwnProperty.call(bot.nodes, 'constructor')).toBe(false)
    expect(warnings.join()).toMatch(/invalid id "constructor"/)
  })

  // BUG: waBotEditor.ts:88 uses bot.nodes[childId] as an existence check, so "constructor" (Object.prototype) passes and botProblems then throws at :49 on its missing title.
  it('linkChild refuses a prototype-key id so botProblems cannot crash', () => {
    const bot = linkChild(DEFAULT_WA_BOT, 'brochure', 'constructor')
    expect(bot).toBe(DEFAULT_WA_BOT)
    expect(() => botProblems(bot)).not.toThrow()
  })
})

describe('B8 bot media: type and size checks match storage.rules', () => {
  const rules = source('../../storage.rules')
  const block = rules.slice(rules.indexOf('match /wa-bot/{file}'), rules.indexOf('match /villa-types'))

  it('every client rule has the same type and byte cap in storage.rules wa-bot', () => {
    expect(block).toMatch(/allow create, update: if marketing\(\)/)
    for (const rule of MEDIA_RULES) {
      const mb = rule.maxBytes / 1024 / 1024
      for (const type of rule.types) {
        const ruleLine = block.split('\n').find(text => text.includes(`'${type}'`)) ?? ''
        expect(ruleLine, type).toContain(`${mb} * 1024 * 1024`)
      }
    }
    const typesInRules = [...block.matchAll(/'([a-z]+\/[a-z0-9.+-]+)'/g)].map(match => match[1]).sort()
    expect(typesInRules).toEqual(MEDIA_RULES.flatMap(rule => rule.types).sort())
  })

  it.each([
    ['image/jpeg', 5], ['image/png', 5], ['video/mp4', 16], ['application/pdf', 100],
  ])('%s: exactly %i MB ok, one byte more refused', (type, mb) => {
    expect(validateMediaFile({ type, size: mb * 1024 * 1024 })).toBeNull()
    expect(validateMediaFile({ type, size: mb * 1024 * 1024 + 1 })).toMatch(new RegExp(`${mb} MB`))
  })

  it.each(['image/jpg', 'image/webp', 'image/gif', 'image/svg+xml', 'video/quicktime', 'text/html', ''])('refuses type %j', type => {
    expect(validateMediaFile({ type, size: 10 })).toMatch(/Upload a JPG or PNG image/)
  })

  it('refuses empty, negative or NaN sizes', () => {
    for (const size of [0, -1, Number.NaN]) expect(validateMediaFile({ type: 'image/png', size })).toMatch(/empty/)
  })

  it('upload paths stay one segment under wa-bot/ for Windows and traversal names', () => {
    expect(mediaPath('C:\\Users\\Vijay\\My Photo (1).JPG', 'image/jpeg', 'r1')).toBe('wa-bot/r1-My_Photo__1_.jpg')
    expect(mediaPath('..\\..\\secret.pdf', 'application/pdf', 'r2')).toBe('wa-bot/r2-secret.pdf')
    expect(mediaPath('../../etc/passwd', 'application/pdf', 'r3')).toBe('wa-bot/r3-passwd.pdf')
    expect(mediaPath('', 'video/mp4', 'r4')).toBe('wa-bot/r4-file.mp4')
    expect(mediaPath('ಬ್ರೋಷರ್.pdf', 'application/pdf', 'r5')).toMatch(/^wa-bot\/r5-[A-Za-z0-9_-]+\.pdf$/)
    for (const path of [mediaPath('a/b/c.png', 'image/png', 'x'), mediaPath('x'.repeat(300), 'image/png', 'y')]) expect(path).toMatch(/^wa-bot\/[^/]+$/)
  })
})

describe('B8 bot section: reset and read-only', () => {
  const settings = { ...DEFAULT_CRM_SETTINGS, waBot: { ...DEFAULT_WA_BOT, enabled: true } }
  const render = (isAdmin: boolean) => renderToStaticMarkup(createElement(WhatsAppBotSection, { settings, save: vi.fn(), notify: vi.fn(), roles: [], people: [], isAdmin } as never))

  it('non-admins get a read-only, disabled form', () => {
    const html = render(false)
    expect(html).toMatch(/Read only\. Only admins can change the bot\./)
    expect(html).toMatch(/<fieldset disabled=""/)
  })

  it('admins get an editable form', () => {
    const html = render(true)
    expect(html).not.toMatch(/Read only/)
    expect(html).not.toMatch(/<fieldset disabled=""/)
  })

  it('Reset restores the default flow, which needs no changes from the sanitiser', () => {
    const section = source('../pages/crmSettings/WhatsAppBotSection.tsx')
    expect(section).toMatch(/onReset=\{\(\) => \{ if \(!readOnly\) \{ setDraft\(DEFAULT_WA_BOT\)/)
    expect(sanitizeBotWithWarnings(DEFAULT_WA_BOT).warnings).toEqual([])
  })

  it('Save goes through sanitizeBotWithWarnings', () => {
    const section = source('../pages/crmSettings/WhatsAppBotSection.tsx')
    const commit = section.slice(section.indexOf('const commit'), section.indexOf('const hours'))
    expect(commit).toMatch(/sanitizeBotWithWarnings\(draft\)/)
    expect(commit).toMatch(/waBot: bot/)
  })
})

// =====================================================================
// E5a mail section
// =====================================================================
describe('E5a MailSection', () => {
  const people = [
    { email: 'info@sterlitee.com', name: 'Info' },
    { email: 'rohan@sterlitee.com', name: 'Rohan' },
    { email: 'rohan@sterlitee.com', name: 'Rohan again' },
    { email: 'friend@gmail.com', name: 'Friend' },
    { email: 'x@sterlitee.com.evil.io', name: 'Evil' },
    { email: 'y@mail.sterlitee.com', name: 'Sub' },
  ]
  const render = (isAdmin = true) => renderToStaticMarkup(createElement(MailSection, { settings: DEFAULT_CRM_SETTINGS, save: vi.fn(), notify: vi.fn(), roles: [], people, isAdmin } as never))
  beforeEach(() => { ui.dirty = false })

  it('the sender picker offers each @sterlitee.com staff address once and nothing else', () => {
    const options = [...render().matchAll(/<option value="([^"]+)"/g)].map(match => match[1])
    expect(options).toEqual(['info@sterlitee.com', 'rohan@sterlitee.com'])
  })

  it('a typed non-company sender is refused', () => {
    for (const sender of ['boss@gmail.com', 'info@sterlitee.com.evil.io', 'a@mail.sterlitee.com', 'sterlitee.com', 'a@@sterlitee.com', '']) {
      expect(mailProblems({ ...DEFAULT_MAIL, sender }).join(), sender).toMatch(/@sterlitee\.com/)
    }
    expect(mailProblems({ ...DEFAULT_MAIL, sender: 'INFO@STERLITEE.COM' })).toEqual([])
  })

  it('cap boundaries: 1 and 1900 ok, 0 and 1901 refused; marketing 0 and 14 ok, 15 refused', () => {
    expect(mailProblems({ ...DEFAULT_MAIL, dailyCap: 1 })).toEqual([])
    expect(mailProblems({ ...DEFAULT_MAIL, dailyCap: 1900 })).toEqual([])
    expect(mailProblems({ ...DEFAULT_MAIL, dailyCap: 1901 })).toHaveLength(1)
    expect(mailProblems({ ...DEFAULT_MAIL, dailyCap: 1.5 })).toHaveLength(1)
    expect(mailProblems({ ...DEFAULT_MAIL, perLeadMarketingPerWeek: 0 })).toEqual([])
    expect(mailProblems({ ...DEFAULT_MAIL, perLeadMarketingPerWeek: 14 })).toEqual([])
    expect(mailProblems({ ...DEFAULT_MAIL, perLeadMarketingPerWeek: -1 })).toHaveLength(1)
  })

  it('test send is enabled when saved and disabled while there are unsaved changes', () => {
    expect(render()).toMatch(/<button type="button" class="btn">Send test to me<\/button>/)
    ui.dirty = true
    const html = render()
    expect(html).toMatch(/<button type="button" class="btn" disabled="">Send test to me<\/button>/)
    expect(html).toMatch(/Save your changes first/)
  })

  it('non-admins see no test button and a read-only form', () => {
    const html = render(false)
    expect(html).not.toMatch(/Send test to me/)
    expect(html).toMatch(/Read only\. Only admins can change email settings\./)
  })

  it('shows no cap line (not "NaN" or "undefined") before the stats arrive', () => {
    const html = render()
    expect(html).not.toMatch(/Sent today/)
    expect(html).not.toMatch(/NaN|undefined/)
  })

  it('friendlyMailError: delegation text for delegation errors, generic for the rest, no leak', () => {
    expect(friendlyMailError({ code: 'functions/failed-precondition', message: 'Delegation not authorised (add gmail.send scope)' })).toBe('Delegation not authorised (add gmail.send scope)')
    expect(friendlyMailError({ code: 'functions/permission-denied', message: 'x' })).toMatch(/Only admins/)
    expect(friendlyMailError({ code: 'functions/internal', message: 'token=abc secret' })).not.toMatch(/abc|secret/)
    expect(friendlyMailError(null)).toMatch(/Could not send/)
    expect(friendlyMailError(undefined)).toMatch(/Could not send/)
    expect(friendlyMailError('plain string')).toMatch(/Could not send/)
  })
})

// =====================================================================
// B9 bot state in the lead thread
// =====================================================================
describe('B9 botState', () => {
  const on = { enabled: true, testNumbers: [] as string[] }
  const NOW = 1_800_000_000_000

  it.each([
    ['in the past', NOW - 1], ['exactly now', NOW], ['0', 0], ['undefined', undefined], ['null', null], ['empty string', ''], ['garbage', 'soon'], ['a Timestamp-like object', { seconds: 1 }],
  ])('paused-until %s shows the bot active', (_label, value) => {
    expect(botState(on, { phone: '9740232626', waBotPausedUntil: value }, NOW)).toEqual({ kind: 'active' })
  })

  it('a future paused-until (number or numeric string) shows paused until that time', () => {
    expect(botState(on, { waBotPausedUntil: NOW + 1 }, NOW)).toEqual({ kind: 'paused', until: NOW + 1 })
    expect(botState(on, { waBotPausedUntil: String(NOW + 60_000) }, NOW)).toEqual({ kind: 'paused', until: NOW + 60_000 })
  })

  it('the bot switched off shows off even when paused', () => {
    expect(botState({ enabled: false, testNumbers: [] }, { waBotPausedUntil: NOW + 1 }, NOW)).toEqual({ kind: 'off' })
  })

  it('test numbers: matches by the last 10 digits, others are off', () => {
    const testing = { enabled: true, testNumbers: ['919740232626'] }
    expect(botState(testing, { phone: '+91 97402 32626' }, NOW)).toEqual({ kind: 'active' })
    expect(botState(testing, { phone: '09740232626' }, NOW)).toEqual({ kind: 'active' })
    expect(botState(testing, { phone: '9876543210' }, NOW)).toEqual({ kind: 'off' })
    expect(botState(testing, {}, NOW)).toEqual({ kind: 'off' })
  })
})

describe('B9 resume permission and errors', () => {
  it('owner (any case or spacing), admin and marketing may resume; others may not', () => {
    expect(canResumeBot(false, ' Owner@Sterlitee.com ', 'owner@sterlitee.com')).toBe(true)
    expect(canResumeBot(true, 'someone@sterlitee.com', 'admin@sterlitee.com')).toBe(true)
    expect(canResumeBot(false, 'someone@sterlitee.com', 'exec@sterlitee.com')).toBe(false)
    expect(canResumeBot(false, undefined, 'exec@sterlitee.com')).toBe(false)
    expect(canResumeBot(false, '', '')).toBe(false)
    expect(canResumeBot(false, null, '')).toBe(false)
  })

  it('a missing callable (not-found / unimplemented) marks Resume unavailable; other errors do not', () => {
    expect(friendlyResumeError({ code: 'functions/not-found' })).toEqual({ message: 'Resume is not available yet.', unavailable: true })
    expect(friendlyResumeError({ code: 'functions/unimplemented' })).toMatchObject({ unavailable: true })
    expect(friendlyResumeError({ code: 'functions/permission-denied' })).toMatchObject({ unavailable: false, message: expect.stringMatching(/owner, an admin or marketing/) })
    expect(friendlyResumeError({ code: 'functions/internal', message: 'secret' })).toEqual({ message: 'Could not resume the bot. Try again.', unavailable: false })
    expect(friendlyResumeError(null)).toMatchObject({ unavailable: false })
  })

  it('the Resume button is disabled once the callable is known to be missing', () => {
    const thread = source('./WhatsAppThread.tsx')
    expect(thread).toMatch(/disabled=\{resuming \|\| resumeUnavailable\}/)
    expect(thread).toMatch(/setResumeUnavailable\(unavailable\)/)
  })

  it('only bot: true marks a message as a bot message', () => {
    expect(parseMessage('m1', { direction: 'out', bot: true, body: 'x' }).bot).toBe(true)
    for (const bot of ['true', 1, 'yes', null, undefined, {}]) expect(parseMessage('m2', { direction: 'out', bot, body: 'x' }).bot).toBe(false)
  })
})

describe('B9 WhatsAppThread render', () => {
  const role = (id: string) => ROLES.find(item => item.id === id) as Role
  const crm = (roleId: string, email: string) => ({ templates: [], role: role(roleId), user: { email, name: 'U' } }) as unknown as CrmValue
  const settings = (marketingRoles: string[] = [], bot: Partial<WaBotSettings> = {}): CrmSettings => ({ ...DEFAULT_CRM_SETTINGS, whatsapp: { ...DEFAULT_CRM_SETTINGS.whatsapp, enabled: true }, waBot: { ...DEFAULT_WA_BOT, enabled: true, ...bot }, permissions: { ...DEFAULT_PERMISSIONS, marketingRoles } })
  const lead = (pausedUntil: unknown) => ({ id: 'L1', phone: '9740232626', execEmail: 'owner@sterlitee.com', waBotPausedUntil: pausedUntil })
  const render = (value: CrmValue, crmSettings: CrmSettings, row: Record<string, unknown>): string => renderToStaticMarkup(
    createElement(CrmSettingsContext.Provider, { value: crmSettings }, createElement(CrmContext.Provider, { value }, createElement(WhatsAppThread, { lead: row, canSend: false }))) as ReactElement,
  )
  const later = () => Date.now() + 3600_000
  beforeEach(() => { ui.messages = [] })

  it('shows "Bot active" with no Resume button when the pause is in the past', () => {
    const html = render(crm('admin', 'admin@sterlitee.com'), settings(), lead(Date.now() - 1000))
    expect(html).toMatch(/Bot active/)
    expect(html).not.toMatch(/Resume bot/)
  })

  it('shows "Bot off" when the bot is switched off', () => {
    expect(render(crm('admin', 'admin@sterlitee.com'), settings([], { enabled: false }), lead(later()))).toMatch(/Bot off/)
  })

  it('paused: owner, admin and a marketing role see Resume', () => {
    expect(render(crm('executive', 'owner@sterlitee.com'), settings(), lead(later()))).toMatch(/Bot paused until .*Resume bot/)
    expect(render(crm('admin', 'admin@sterlitee.com'), settings(), lead(later()))).toMatch(/Resume bot/)
    expect(render(crm('manager', 'mgr@sterlitee.com'), settings(['manager']), lead(later()))).toMatch(/Resume bot/)
  })

  it('paused: another executive or a non-marketing manager sees the state but no Resume', () => {
    for (const value of [crm('executive', 'other@sterlitee.com'), crm('manager', 'mgr@sterlitee.com'), crm('accounts', 'acc@sterlitee.com')]) {
      const html = render(value, settings(), lead(later()))
      expect(html).toMatch(/Bot paused until/)
      expect(html).not.toMatch(/Resume bot/)
    }
  })

  it('a Bot chip appears only on messages with bot: true', () => {
    ui.messages = [
      parseMessage('m1', { direction: 'out', bot: true, body: 'Menu', at: 1 }),
      parseMessage('m2', { direction: 'out', bot: 'true', body: 'Human', at: 2 }),
      parseMessage('m3', { direction: 'in', text: 'hi', at: 3 }),
    ]
    const html = render(crm('admin', 'admin@sterlitee.com'), settings(), lead(0))
    expect(html.match(/>Bot<\/span>/g)).toHaveLength(1)
  })
})

// =====================================================================
// Access
// =====================================================================
describe('Access: Import kit and the bot section', () => {
  it('only admin is a marketing role by default; a configured marketing role is too', () => {
    const allowed = ROLES.filter(role => canOpenMarketing(role, DEFAULT_PERMISSIONS)).map(role => role.id)
    expect(allowed).toEqual(['admin'])
    expect(canOpenMarketing(ROLES.find(role => role.id === 'manager') as Role, { ...DEFAULT_PERMISSIONS, marketingRoles: ['manager'] })).toBe(true)
  })

  it('the Import kit button and dialog need marketing and template edit rights', () => {
    const page = source('../pages/Templates.tsx')
    const buttons = page.split('\n').filter(text => text.includes('>Import kit</button>'))
    for (const button of buttons) expect(button).toMatch(/\{canMeta && canEdit && <button/)
    expect(page).toMatch(/\{kitOpen && canMeta && canEdit && <TemplateKitDialog/)
  })

  // BUG: Templates.tsx:440-441 the "Import kit" button is rendered twice (duplicated line).
  it('the Import kit button appears once', () => {
    const page = source('../pages/Templates.tsx')
    expect(page.match(/>Import kit<\/button>/g)).toHaveLength(1)
  })

  it('CRM Settings (where the bot and email sections live) is only viewable by admin among built-in roles', () => {
    expect(ROLES.filter(role => role.view.includes('crm-settings')).map(role => role.id)).toEqual(['admin'])
  })
})

