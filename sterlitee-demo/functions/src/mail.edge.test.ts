import crypto, { createHmac } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { describe, expect, it, vi } from 'vitest'
import type { Firestore } from 'firebase-admin/firestore'
import { CalendarError } from './calendarApi'
import { buildMime } from './gmailApi'
import { DEFAULT_MAIL, emailKey, getUnsubscribeKey, isCompanySender, newUnsubscribeKey, renderEmail, sanitizeMail, signUnsubscribe, verifyUnsubscribe } from './mailLib'
import { BACKOFF_SECONDS, flushMail, processMail, scrubMail, type MailItem } from './mailSend'
import { handleUnsubscribe } from './mailUnsubscribe'
import { blankContext, buildMailOutbox, dedupeKeyOf, isLive, mailOutboxId, matchTemplates, reminderCandidates, templateById, type TemplateLite } from './waTriggerLib'
import { onDealStageChanged, onLeadCreated, onLeadStatusChanged, onVisitCreated } from './waTriggers'
import { makeDb } from './waFakeDb.testutil'

type Data = Record<string, unknown>
const DAY = 86_400_000
const WEEK = 7 * DAY
// 2026-12-21 10:00 IST
const NOW = Date.parse('2026-12-21T04:30:00Z')
const TODAY = '2026-12-21'
const EMAIL = 'ravi@example.com'
const KEY = newUnsubscribeKey()

const headerLines = (mime: string) => mime.split('\r\n\r\n')[0].split('\r\n')
const decodeWord = (value: string) => value.replace(/=\?UTF-8\?B\?([^?]*)\?=/g, (_m, b64: string) => Buffer.from(b64, 'base64').toString('utf8'))

// ---------------------------------------------------------------- buildMime
describe('buildMime header injection (E1)', () => {
  const build = (subject: string, options = {}) => buildMime('info@sterlitee.com', EMAIL, subject, '<p>x</p>', [], 'B', options)
  const injected = (mime: string) => {
    const lines = headerLines(mime)
    return lines.some(line => /^(bcc|cc):/i.test(line)) || lines.filter(line => /^(to|from):/i.test(line)).length !== 2
  }

  it.each([
    ['CRLF', 'Hi\r\nBcc: evil@x.com'],
    ['LF only', 'Hi\nBcc: evil@x.com'],
    ['CR only', 'Hi\rBcc: evil@x.com'],
    ['double CRLF (body split)', 'Hi\r\n\r\n<script>evil</script>'],
  ])('subject with %s cannot add a header or end the header block', (_label, subject) => {
    const mime = build(subject)
    expect(injected(mime)).toBe(false)
    expect(headerLines(mime).filter(line => line.startsWith('Subject:'))).toHaveLength(1)
    expect(mime.split('\r\n\r\n')[0]).toContain('MIME-Version: 1.0')
  })
  it('fromName with CRLF, quotes and an address stays one quoted display name', () => {
    const mime = build('s', { fromName: 'Evil" <x@evil.com>\r\nBcc: evil@x.com' })
    const from = headerLines(mime).filter(line => line.startsWith('From:'))
    expect(from).toEqual(['From: "Evil <x@evil.com> Bcc: evil@x.com" <info@sterlitee.com>'])
    expect(injected(mime)).toBe(false)
  })
  it('replyTo with CRLF stays on the Reply-To line', () => {
    const mime = build('s', { replyTo: 'a@b.com\r\nBcc: evil@x.com' })
    expect(headerLines(mime).filter(line => line.startsWith('Reply-To:'))).toEqual(['Reply-To: a@b.com Bcc: evil@x.com'])
    expect(injected(mime)).toBe(false)
  })
  it('header names with CRLF, spaces or a colon are dropped; values are one line', () => {
    const mime = build('s', { headers: { 'X-A\r\nBcc': 'evil@x.com', 'X B': '1', 'X:C': '2', '': '3', '1X': '4', 'X-Ok': 'v\r\nBcc: evil@x.com' } })
    const lines = headerLines(mime)
    expect(lines.filter(line => /^X-/.test(line))).toEqual(['X-Ok: v Bcc: evil@x.com'])
    expect(lines.some(line => /^(X B|X:C|1X|:)/.test(line))).toBe(false)
    expect(injected(mime)).toBe(false)
  })
  it('Kannada and Hindi subjects become a UTF-8 encoded word that decodes back', () => {
    for (const subject of ['ನಮಸ್ಕಾರ ರವಿ', 'नमस्ते रवि जी']) {
      const line = headerLines(build(subject)).find(l => l.startsWith('Subject:')) as string
      expect(line).toMatch(/^Subject: [\x20-\x7e]+$/)
      expect(decodeWord(line.slice('Subject: '.length).replace(/\s+/g, ''))).toBe(subject)
    }
  })
  it('a non-ASCII display name is encoded, not quoted raw', () => {
    const line = headerLines(build('s', { fromName: 'ಸ್ಟರ್ಲೈಟ್' })).find(l => l.startsWith('From:')) as string
    expect(line).toMatch(/^From: =\?UTF-8\?B\?[A-Za-z0-9+/=]+\?= <info@sterlitee.com>$/)
  })
  // BUG (low, RFC 2047 §2): an encoded word may be at most 75 chars; encodedWord() emits one word for the whole subject.
  it('every RFC 2047 encoded word in a long Kannada subject is at most 75 characters', () => {
    const line = headerLines(build('ನಿಮ್ಮ ಸೈಟ್ ಭೇಟಿ ನಾಳೆ ಬೆಳಿಗ್ಗೆ ಹತ್ತು ಗಂಟೆಗೆ ನಿಗದಿಯಾಗಿದೆ')).find(l => l.startsWith('Subject:')) as string
    for (const word of line.match(/=\?[^?]+\?B\?[^?]*\?=/g) ?? []) expect(word.length).toBeLessThanOrEqual(75)
  })
  // BUG (low, RFC 5322 §2.1.1): no folding, and the server never caps the subject, so a long subject exceeds the 998-char line limit.
  it('a 1200-character subject keeps every header line within 998 characters', () => {
    for (const line of headerLines(build('A'.repeat(1200)))) expect(line.length).toBeLessThanOrEqual(998)
  })
  it('HR callers (no options) get no Reply-To or extra headers and a bare From', () => {
    const lines = headerLines(build('s'))
    expect(lines[0]).toBe('From: info@sterlitee.com')
    expect(lines.some(line => line.startsWith('Reply-To:'))).toBe(false)
  })
})

// ---------------------------------------------------------------- renderEmail
describe('renderEmail (E1)', () => {
  const url = `https://u.example/unsub?t=${signUnsubscribe(KEY, { email: EMAIL, leadId: 'L1' })}`
  const render = (body: string, context = {}, subject = 'S', settings?: { footerHtml: string; unsubscribeText: string }) => renderEmail({ subject, body }, blankContext(context), url, settings)
  const anchors = (html: string) => html.match(/<a\b/g)?.length ?? 0

  it('escapes a <script> merge value', () => {
    const { html } = render('Hi {{name}}', { name: '<script>alert(1)</script>' })
    expect(html).not.toMatch(/<script/i)
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  })
  it('an attribute-breaking merge value cannot add an attribute or tag', () => {
    const { html } = render('Hi {{name}} from {{project}}', { name: '" onmouseover="alert(1)', project: "'><img src=x onerror=alert(1)>" })
    expect(html).not.toMatch(/onmouseover="/)
    expect(html).not.toMatch(/<img/i)
    expect(html).toContain('&quot;')
    expect(html).toContain('&#39;')
  })
  it('a javascript: merge value is text only, never an href', () => {
    const { html } = render('Visit {{city}}', { city: 'javascript:alert(1)' })
    expect(html).not.toMatch(/href="javascript:/i)
    expect(anchors(html)).toBe(1)
  })
  it('{{unsubscribe_url}} inside an href in the template does not create a second live link', () => {
    const { html } = render('<a href="{{unsubscribe_url}}">stop</a>')
    expect(anchors(html)).toBe(1)
    expect(html).toContain('&lt;a href=&quot;')
  })
  it('an unsubscribe URL with quotes or tags is escaped inside the footer href', () => {
    const out = renderEmail({ subject: 's', body: 'b' }, blankContext(), 'https://x/?t=a"><script>x</script>')
    expect(out.html).not.toMatch(/<script/i)
    expect(out.html).toContain('href="https://x/?t=a&quot;&gt;&lt;script&gt;')
  })
  it('unknown fields stay literal in body and subject', () => {
    const out = render('Hello {{foo}} {{name}}', { name: 'Ravi' }, 'About {{bar}}')
    expect(out.html).toContain('{{foo}}')
    expect(out.html).toContain('Ravi')
    expect(out.subject).toBe('About {{bar}}')
  })
  it('{{ name }} and {{  unsubscribe_url  }} with spaces are merged', () => {
    const { html } = render('Hi {{ name }}, leave: {{  unsubscribe_url  }}', { name: 'Ravi' })
    expect(html).toContain('Hi Ravi')
    expect(html).not.toContain('unsubscribe_url')
  })
  it('a merge value that looks like a placeholder is not expanded again', () => {
    const out = render('Hi {{name}}', { name: '{{unsubscribe_url}} {{phone}}', phone: '999' }, 'For {{name}}')
    expect(out.html).toContain('Hi {{unsubscribe_url}} {{phone}}')
    expect(out.html).not.toContain('999')
    expect(out.subject).toBe('For {{unsubscribe_url}} {{phone}}')
  })
  it('the footer link is always last, even when the body already has the link or is empty', () => {
    for (const body of ['Stop: {{unsubscribe_url}}', '', '   ']) {
      const { html } = render(body)
      expect(html).toMatch(/<a href="[^"]+">Unsubscribe<\/a><\/p>$/)
      expect(anchors(html)).toBe(1)
    }
  })
  it('the unsubscribe text is escaped; footerHtml is kept', () => {
    const { html } = render('b', {}, 's', { footerHtml: '<b>Regal Park</b>', unsubscribeText: '<i>Stop</i>' })
    expect(html).toContain('<b>Regal Park</b><br>')
    expect(html).toContain('&lt;i&gt;Stop&lt;/i&gt;</a>')
  })
  it('the subject drops CR/LF from merge values and strips {{unsubscribe_url}}', () => {
    const out = render('b', { name: 'Ravi\r\nBcc: evil@x.com' }, 'Hi {{name}} {{unsubscribe_url}}')
    expect(out.subject).not.toMatch(/[\r\n]/)
    expect(out.subject).toBe('Hi Ravi Bcc: evil@x.com')
  })
  it('the subject is plain text: merge values are not HTML-escaped there', () => {
    expect(render('b', { name: 'A & B' }, 'Hi {{name}}').subject).toBe('Hi A & B')
  })
})

// ---------------------------------------------------------------- sanitizeMail
describe('sanitizeMail (E1, §1.9)', () => {
  it.each([
    ['look-alike suffix', 'info@sterlitee.com.evil.com'],
    ['other domain', 'x@evil.com'],
    ['subdomain', 'sales@mail.sterlitee.com'],
    ['prefix domain', 'x@evilsterlitee.com'],
    ['display name', '"Info" <sales@sterlitee.com>'],
    ['two @', 'x@evil.com@sterlitee.com'],
    ['CRLF smuggle', 'sales@sterlitee.com\r\nBcc: x@evil.com'],
    ['list', 'x@evil.com,sales@sterlitee.com'],
    ['not a string', 42],
    ['empty', ''],
  ])('rejects a %s sender and falls back to info@', (_label, sender) => {
    expect(sanitizeMail({ sender }).sender).toBe('info@sterlitee.com')
  })
  it('accepts and lowercases an uppercase company address, trimmed', () => {
    expect(sanitizeMail({ sender: '  Sales@STERLITEE.COM ' }).sender).toBe('sales@sterlitee.com')
  })
  it.each([
    [0, 1], [-5, 1], [Number.NaN, 300], [Number.POSITIVE_INFINITY, 1900], [1e9, 1900], [1.5, 1], ['100', 300],
    [1, 1], [1900, 1900], [1901, 1900], [null, 300], [undefined, 300],
  ])('dailyCap %s becomes %s (numbers are clamped to 1..1900, non-numbers fall back to the default)', (input, expected) => {
    expect(sanitizeMail({ dailyCap: input }).dailyCap).toBe(expected)
  })
  it('perLeadMarketingPerWeek allows 0 and rejects negatives and > 14', () => {
    expect(sanitizeMail({ perLeadMarketingPerWeek: 0 }).perLeadMarketingPerWeek).toBe(0)
    expect(sanitizeMail({ perLeadMarketingPerWeek: -1 }).perLeadMarketingPerWeek).toBe(2)
    expect(sanitizeMail({ perLeadMarketingPerWeek: 15 }).perLeadMarketingPerWeek).toBe(2)
  })
  it.each([null, undefined, 'x', [], 5])('non-object input %s gives the defaults', raw => {
    expect(sanitizeMail(raw)).toEqual(DEFAULT_MAIL)
  })
  it('enabled must be literally true', () => {
    expect(sanitizeMail({ enabled: 'true' }).enabled).toBe(false)
    expect(sanitizeMail({ enabled: 1 }).enabled).toBe(false)
  })
  it('replyTo with CRLF or a list is dropped; names are one line and capped', () => {
    expect(sanitizeMail({ replyTo: 'a@b.com\r\nBcc: x@evil.com' }).replyTo).toBe('')
    expect(sanitizeMail({ replyTo: 'a@b.com, c@d.com' }).replyTo).toBe('')
    expect(sanitizeMail({ replyTo: 'sales@b.com' }).replyTo).toBe('sales@b.com')
    const named = sanitizeMail({ senderName: `A\r\nB${'x'.repeat(100)}`, unsubscribeText: 'y'.repeat(100) })
    expect(named.senderName).toMatch(/^A B/)
    expect(named.senderName).toHaveLength(80)
    expect(named.unsubscribeText).toHaveLength(60)
  })
  describe('footer stripping', () => {
    it.each([
      ['script', '<script>alert(1)</script>ok'],
      ['uppercase SCRIPT', '<SCRIPT>alert(1)</SCRIPT>ok'],
      ['spaced tag', '< script >alert(1)</ script >ok'],
      ['iframe', '<iframe src="https://evil"></iframe>ok'],
      ['object', '<object data=x></object>ok'],
      ['script with attributes', '<script src="https://evil/x.js" defer></script>ok'],
    ])('removes %s', (_label, footerHtml) => {
      const out = sanitizeMail({ footerHtml }).footerHtml
      expect(out).not.toMatch(/<\s*(script|iframe|object)/i)
      expect(out).toContain('ok')
    })
    it('an unclosed <script>, or a void <embed>, removes the rest of the footer', () => {
      expect(sanitizeMail({ footerHtml: 'ok<script>alert(1)' }).footerHtml).toBe('ok')
      expect(sanitizeMail({ footerHtml: 'ok<embed src=x>tail' }).footerHtml).toBe('ok')
    })
    it('nested same tags leave no opening script', () => {
      expect(sanitizeMail({ footerHtml: '<script><script>x</script></script>ok' }).footerHtml).not.toMatch(/<\s*script/i)
    })
    it('keeps ordinary markup and caps at 2000 chars', () => {
      expect(sanitizeMail({ footerHtml: '<b>Regal Park</b>, Bengaluru' }).footerHtml).toBe('<b>Regal Park</b>, Bengaluru')
      expect(sanitizeMail({ footerHtml: 'x'.repeat(3000) }).footerHtml).toHaveLength(2000)
    })
    // BUG (medium): one regex pass; removing the inner pair re-forms an outer <script>.
    it('a split tag (<scr<script></script>ipt>) does not reassemble into a script', () => {
      expect(sanitizeMail({ footerHtml: '<scr<script></script>ipt>alert(1)</script>' }).footerHtml).not.toMatch(/<\s*script/i)
    })
    // BUG (low; admin-only input, most mail clients strip it, but the CRM preview may render it): event handlers survive.
    it('removes onerror and other on* handlers', () => {
      expect(sanitizeMail({ footerHtml: '<img src=x onerror=alert(1)>' }).footerHtml).not.toMatch(/\bon\w+\s*=/i)
    })
    // BUG (low, same reason): javascript: URLs survive.
    it('removes javascript: hrefs', () => {
      expect(sanitizeMail({ footerHtml: '<a href="javascript:alert(1)">x</a>' }).footerHtml).not.toMatch(/javascript:/i)
    })
  })
  describe('isCompanySender', () => {
    it('accepts the domain in any case and rejects subdomains and look-alikes', () => {
      expect(isCompanySender('Info@Sterlitee.COM')).toBe(true)
      expect(isCompanySender('a@mail.sterlitee.com')).toBe(false)
      expect(isCompanySender('info@sterlitee.com.evil.com')).toBe(false)
    })
    // BUG (latent; no production caller yet): only endsWith is checked, so a list or a display-name string passes.
    it('rejects a list or a malformed string that merely ends with @sterlitee.com', () => {
      expect(isCompanySender('x@evil.com,a@sterlitee.com')).toBe(false)
      expect(isCompanySender('"x@evil.com" a@sterlitee.com')).toBe(false)
    })
  })
})

// ---------------------------------------------------------------- unsubscribe token
describe('unsubscribe token (E1)', () => {
  const token = signUnsubscribe(KEY, { email: EMAIL, leadId: 'L1' })
  const [body, signature] = token.split('.')
  const swap = (value: string, at: number) => value.slice(0, at) + (value[at] === 'A' ? 'B' : 'A') + value.slice(at + 1)

  it('round-trips and lowercases the address; case variants sign the same token', () => {
    expect(verifyUnsubscribe(KEY, token)).toEqual({ emailKey: emailKey(EMAIL), leadId: 'L1' })
    expect(signUnsubscribe(KEY, { email: '  RAVI@Example.COM ', leadId: 'L1' })).toBe(token)
    expect(emailKey('RAVI@Example.COM ')).toBe(emailKey(EMAIL))
  })
  it('changing any single body character fails', () => {
    for (let at = 0; at < body.length; at++) expect(verifyUnsubscribe(KEY, `${swap(body, at)}.${signature}`)).toBeNull()
  })
  it('changing any signature character except the padding bits of the last one fails', () => {
    for (let at = 0; at < signature.length - 1; at++) expect(verifyUnsubscribe(KEY, `${body}.${swap(signature, at)}`)).toBeNull()
  })
  it.each([
    ['last char dropped', token.slice(0, -1)],
    ['signature halved', token.slice(0, body.length + 1 + 20)],
    ['body only', body],
    ['body and dot', `${body}.`],
    ['dot and signature', `.${signature}`],
    ['extra segment', `${token}.x`],
    ['padding', `${token}=`],
    ['standard base64 chars', `${body}.${signature.replace(/^./, '+')}`],
    ['whitespace', ` ${token}`],
    ['empty', ''],
    ['over 1000 chars', `${'a'.repeat(1000)}.${signature}`],
  ])('rejects a token with %s', (_label, value) => {
    expect(verifyUnsubscribe(KEY, value)).toBeNull()
  })
  it.each([null, undefined, 42, [token], { t: token }])('rejects a non-string token %s', value => {
    expect(verifyUnsubscribe(KEY, value)).toBeNull()
  })
  it('rejects a wrong key and an empty key', () => {
    expect(verifyUnsubscribe(newUnsubscribeKey(), token)).toBeNull()
    expect(verifyUnsubscribe('', token)).toBeNull()
  })
  it('a validly signed body that is not the expected JSON is rejected', () => {
    const signed = (raw: string) => {
      const b = Buffer.from(raw, 'utf8').toString('base64url')
      return `${b}.${createHmac('sha256', KEY).update(b).digest('base64url')}`
    }
    for (const raw of ['not json', 'null', '[]', '{"e":"","l":"L1"}', '{"e":"a@b.co","l":7}', '{"l":"L1"}']) expect(verifyUnsubscribe(KEY, signed(raw))).toBeNull()
  })
  it('the signature cannot be replayed for a different lead or address', () => {
    const other = Buffer.from(JSON.stringify({ e: EMAIL, l: 'L2' })).toString('base64url')
    expect(verifyUnsubscribe(KEY, `${other}.${signature}`)).toBeNull()
    const victim = Buffer.from(JSON.stringify({ e: 'boss@example.com', l: 'L1' })).toString('base64url')
    expect(verifyUnsubscribe(KEY, `${victim}.${signature}`)).toBeNull()
  })
  it('compares with timingSafeEqual on equal-length buffers, and skips it on a length mismatch', () => {
    // Builtin named imports are live bindings; syncBuiltinESMExports pushes the spy into mailLib's import.
    const spy = vi.spyOn(crypto, 'timingSafeEqual')
    syncBuiltinESMExports()
    try {
      expect(verifyUnsubscribe(KEY, `${body}.${swap(signature, 0)}`)).toBeNull()
      expect(spy).toHaveBeenCalledTimes(1)
      const [a, b] = spy.mock.calls[0] as unknown as [Buffer, Buffer]
      expect([a.length, b.length]).toEqual([32, 32])
      spy.mockClear()
      expect(verifyUnsubscribe(KEY, token.slice(0, -2))).toBeNull()
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
      syncBuiltinESMExports()
    }
  })
  describe('getUnsubscribeKey', () => {
    it('create=false never writes; create=true racing twice writes one key', async () => {
      const docs = new Map<string, Data>()
      const { db } = makeDb(docs)
      expect(await getUnsubscribeKey(db, false)).toBe('')
      expect(docs.has('integrations/mail')).toBe(false)
      const [a, b] = await Promise.all([getUnsubscribeKey(db, true), getUnsubscribeKey(db, true)])
      expect(a).toBe(b)
      expect(a).toMatch(/^[0-9a-f]{64}$/)
      expect(docs.get('integrations/mail')).toEqual({ unsubscribeKey: a })
    })
    it('keeps other fields in integrations/mail', async () => {
      const docs = new Map<string, Data>([['integrations/mail', { other: 1 }]])
      const key = await getUnsubscribeKey(makeDb(docs).db, true)
      expect(docs.get('integrations/mail')).toEqual({ other: 1, unsubscribeKey: key })
    })
  })
})

// ---------------------------------------------------------------- processMail / flushMail
function mailSetup(opts: { mail?: Data | null; lead?: Data | null; item?: Partial<MailItem>; extra?: Record<string, Data> } = {}) {
  const docs = new Map<string, Data>()
  if (opts.mail !== null) docs.set('shared_documents/crm_settings', { doc: { mail: { enabled: true, ...opts.mail } } })
  if (opts.lead !== null) docs.set('crm_leads/L1', { name: 'Ravi', email: EMAIL, ...opts.lead })
  docs.set('mail_outbox/m1', { leadId: 'L1', category: 'utility', subject: 'Hi {{name}}', body: 'Dear {{name}}', context: blankContext({ name: 'Ravi' }), status: 'queued', sendAfter: 0, ...opts.item })
  for (const [path, data] of Object.entries(opts.extra ?? {})) docs.set(path, data)
  const { db: base } = makeDb(docs)
  const query = (name: string, filters: [string, string, number | string][]) => ({
    where: (field: string, op: string, value: number | string) => query(name, [...filters, [field, op, value]]),
    orderBy: () => query(name, filters),
    limit: (max: number) => ({
      get: async () => ({
        docs: [...docs.entries()]
          .filter(([path, data]) => path.startsWith(`${name}/`) && filters.every(([field, op, value]) => (op === '==' ? data[field] === value : data[field] !== undefined && Number(data[field]) <= Number(value))))
          .slice(0, max)
          .map(([path]) => ({ id: path.split('/').pop() as string })),
      }),
    }),
  })
  const db = Object.assign(Object.create(base), { collection: (name: string) => query(name, []) }) as Firestore
  const send = vi.fn(async (..._args: unknown[]) => 'gm-1')
  return { docs, db, send }
}
const outboxDoc = (docs: Map<string, Data>, id = 'm1') => docs.get(`mail_outbox/${id}`) as Data
const queued = (extra: Partial<MailItem> = {}): Data => ({ leadId: 'L1', category: 'utility', subject: 's', body: 'b', context: blankContext(), status: 'queued', sendAfter: 0, ...extra })
const activities = (docs: Map<string, Data>) => [...docs.keys()].filter(path => path.startsWith('lead_activities/'))

describe('processMail (E2)', () => {
  it('claims once when the trigger fires twice concurrently', async () => {
    const { docs, db } = mailSetup()
    const send = vi.fn(async () => {
      await new Promise(resolve => setTimeout(resolve, 5))
      return 'gm-1'
    })
    const results = await Promise.all([processMail(db, 'm1', { now: NOW, send }), processMail(db, 'm1', { now: NOW, send })])
    expect(results.sort()).toEqual([null, 'sent'].sort())
    expect(send).toHaveBeenCalledTimes(1)
    expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 1 })
    expect(activities(docs)).toHaveLength(1)
  })
  it.each([
    ['email disabled', { mail: { enabled: false } }, 'held', 'email_disabled'],
    ['settings doc missing', { mail: null }, 'held', 'email_disabled'],
    ['lead missing', { lead: null }, 'failed', 'lead_not_found'],
    ['archived (true)', { lead: { archived: true } }, 'held', 'lead_archived'],
    ['archived (1)', { lead: { archived: 1 } }, 'held', 'lead_archived'],
    ['bad email', { lead: { email: 'ravi at example' } }, 'held', 'bad_email'],
    ['no email field', { lead: { email: undefined } }, 'held', 'bad_email'],
    ['email with CRLF', { lead: { email: 'ravi@example.com\r\nBcc: x@evil.com' } }, 'held', 'bad_email'],
    ['lead flag opt-out', { lead: { emailOptOut: true } }, 'held', 'opted_out'],
    ['mail_optouts doc', { extra: { [`mail_optouts/${emailKey(EMAIL)}`]: { at: 1 } } }, 'held', 'opted_out'],
    ['weekly cap 0 for marketing', { mail: { perLeadMarketingPerWeek: 0 }, item: { category: 'marketing' } }, 'held', 'weekly_cap'],
  ])('%s → %s/%s, nothing sent, no counter', async (_label, opts, status, reason) => {
    const { docs, db, send } = mailSetup(opts as Parameters<typeof mailSetup>[0])
    expect(await processMail(db, 'm1', { now: NOW, send })).toBe(status)
    expect(outboxDoc(docs)).toMatchObject({ status, reason })
    expect(send).not.toHaveBeenCalled()
    expect(docs.has(`mail_stats/${TODAY}`)).toBe(false)
    expect(activities(docs)).toEqual([])
  })
  it('a held item is never picked up again by the trigger or the flush', async () => {
    const { db, send } = mailSetup({ lead: { emailOptOut: true } })
    await processMail(db, 'm1', { now: NOW, send })
    expect(await processMail(db, 'm1', { now: NOW + DAY, send })).toBeNull()
    expect(await flushMail(db, { now: NOW + DAY, send })).toBe(0)
    expect(send).not.toHaveBeenCalled()
  })
  it('does not claim an item that is not due yet', async () => {
    const { docs, db, send } = mailSetup({ item: { sendAfter: NOW + 1 } })
    expect(await processMail(db, 'm1', { now: NOW, send })).toBeNull()
    expect(outboxDoc(docs).status).toBe('queued')
    expect(await processMail(db, 'm1', { now: NOW + 1, send })).toBe('sent')
  })

  describe('daily cap', () => {
    it('cap 1: the first sends, the second defers to the next IST midnight', async () => {
      const { docs, db, send } = mailSetup({ mail: { dailyCap: 1 }, extra: { 'mail_outbox/m2': queued() } })
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('sent')
      expect(await processMail(db, 'm2', { now: NOW, send })).toBe('queued')
      expect(outboxDoc(docs, 'm2')).toMatchObject({ reason: 'daily_cap', sendAfter: Date.parse('2026-12-21T18:30:00Z') })
      expect(outboxDoc(docs, 'm2').reserved).toBeUndefined()
      expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 1 })
    })
    it('a stats count above the cap (cap lowered mid-day) still defers', async () => {
      const { db, send } = mailSetup({ mail: { dailyCap: 5 }, extra: { [`mail_stats/${TODAY}`]: { count: 50 } } })
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('queued')
      expect(send).not.toHaveBeenCalled()
    })
    it('a deferral at 23:59:59 IST is due one second later and counts on the new IST day', async () => {
      const late = Date.parse('2026-12-21T18:29:59Z')
      const { docs, db, send } = mailSetup({ mail: { dailyCap: 1 }, extra: { [`mail_stats/${TODAY}`]: { count: 1 } } })
      expect(await processMail(db, 'm1', { now: late, send })).toBe('queued')
      expect(outboxDoc(docs).sendAfter).toBe(late + 1000)
      expect(await processMail(db, 'm1', { now: late + 1000, send })).toBe('sent')
      expect(docs.get('mail_stats/2026-12-22')).toEqual({ count: 1 })
      expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 1 })
    })
    it('a deferral at exactly 00:00 IST waits a full day (the new day is already full)', async () => {
      const midnight = Date.parse('2026-12-21T18:30:00Z')
      const { docs, db, send } = mailSetup({ mail: { dailyCap: 1 }, extra: { 'mail_stats/2026-12-22': { count: 1 } } })
      expect(await processMail(db, 'm1', { now: midnight, send })).toBe('queued')
      expect(outboxDoc(docs).sendAfter).toBe(midnight + DAY)
    })
    it('a retry after reserve does not count the day or the marketing week twice', async () => {
      const { docs, db } = mailSetup({ item: { category: 'marketing' } })
      const send = vi.fn().mockRejectedValueOnce(new CalendarError('Sending the email: backend', false, 503)).mockResolvedValueOnce('gm-2')
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('queued')
      const later = NOW + BACKOFF_SECONDS[0] * 1000
      expect(await processMail(db, 'm1', { now: later, send })).toBe('sent')
      expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 1 })
      expect((docs.get('crm_leads/L1') as Data).emailMarketingAt).toEqual([NOW])
    })
  })

  describe('weekly marketing cap (rolling 7 days)', () => {
    it('a send exactly 7 days ago no longer counts; one ms later it does', async () => {
      const a = mailSetup({ mail: { perLeadMarketingPerWeek: 1 }, item: { category: 'marketing' }, lead: { emailMarketingAt: [NOW - WEEK] } })
      expect(await processMail(a.db, 'm1', { now: NOW, send: a.send })).toBe('sent')
      expect((a.docs.get('crm_leads/L1') as Data).emailMarketingAt).toEqual([NOW])
      const b = mailSetup({ mail: { perLeadMarketingPerWeek: 1 }, item: { category: 'marketing' }, lead: { emailMarketingAt: [NOW - WEEK + 1] } })
      expect(await processMail(b.db, 'm1', { now: NOW, send: b.send })).toBe('held')
    })
    it('the window is rolling, not an IST calendar week: Sunday night and Monday morning share it', async () => {
      const sunday = Date.parse('2026-12-20T17:30:00Z') // Sun 23:00 IST
      const monday = Date.parse('2026-12-20T19:30:00Z') // Mon 01:00 IST
      const { db, send } = mailSetup({ mail: { perLeadMarketingPerWeek: 1 }, item: { category: 'marketing' }, lead: { emailMarketingAt: [sunday] } })
      expect(await processMail(db, 'm1', { now: monday, send })).toBe('held')
    })
    it('utility mail is not blocked by, and does not add to, the marketing cap', async () => {
      const full = [NOW - 1000, NOW - 2000]
      const { docs, db, send } = mailSetup({ item: { category: 'utility' }, lead: { emailMarketingAt: full } })
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('sent')
      expect((docs.get('crm_leads/L1') as Data).emailMarketingAt).toEqual(full)
    })
    it('a weekly-cap hold does not consume the daily counter', async () => {
      const { docs, db, send } = mailSetup({ item: { category: 'marketing' }, lead: { emailMarketingAt: [NOW - 1, NOW - 2] } })
      expect(await processMail(db, 'm1', { now: NOW, send })).toBe('held')
      expect(docs.has(`mail_stats/${TODAY}`)).toBe(false)
    })
  })

  describe('errors and retries', () => {
    it('a permanent error with status 0 fails as send_error; transient CalendarError retries', async () => {
      const a = mailSetup()
      expect(await processMail(a.db, 'm1', { now: NOW, send: vi.fn().mockRejectedValue(new CalendarError('bad', true)) })).toBe('failed')
      expect(outboxDoc(a.docs)).toMatchObject({ reason: 'send_error' })
      const b = mailSetup()
      expect(await processMail(b.db, 'm1', { now: NOW, send: vi.fn().mockRejectedValue(new CalendarError('slow', false, 429)) })).toBe('queued')
      expect(outboxDoc(b.docs)).toMatchObject({ reason: 'retry', attempts: 1, sendAfter: NOW + 60_000 })
    })
    it('backs off through every step and fails after the last one', async () => {
      const { docs, db } = mailSetup()
      const send = vi.fn().mockRejectedValue(new Error('socket hang up'))
      let now = NOW
      for (const seconds of BACKOFF_SECONDS) {
        expect(await processMail(db, 'm1', { now, send })).toBe('queued')
        expect(outboxDoc(docs).sendAfter).toBe(now + seconds * 1000)
        now += seconds * 1000
      }
      expect(await processMail(db, 'm1', { now, send })).toBe('failed')
      expect(outboxDoc(docs)).toMatchObject({ reason: 'retries_exhausted', attempts: BACKOFF_SECONDS.length + 1 })
      expect(send).toHaveBeenCalledTimes(BACKOFF_SECONDS.length + 1)
      expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 1 })
    })
    it('a non-Error rejection is scrubbed too', async () => {
      const { docs, db } = mailSetup()
      await processMail(db, 'm1', { now: NOW, send: vi.fn().mockRejectedValue('failed for RAVI@EXAMPLE.COM with Bearer ya29.secret') })
      const error = String(outboxDoc(docs).error)
      expect(error).not.toMatch(/ravi@example\.com|ya29/i)
    })
    it('the stored error never contains the address, the bearer token or a mailto', async () => {
      const { docs, db } = mailSetup()
      const send = vi.fn().mockRejectedValue(new CalendarError('Sending the email: <ravi@example.com> and "info@sterlitee.com"; Authorization: bearer abc.DEF-123', true, 400))
      await processMail(db, 'm1', { now: NOW, send })
      expect(outboxDoc(docs).error).toBe('Sending the email: <[address]> and "[address]"; Authorization: Bearer [token]')
    })
    // BUG (low, defence in depth): the unsubscribe token is a credential and decodes to the address, but scrubMail leaves it.
    it('scrubMail removes an unsubscribe token quoted in an error', () => {
      const t = signUnsubscribe(KEY, { email: EMAIL, leadId: 'L1' })
      const scrubbed = scrubMail(`List-Unsubscribe rejected: <https://x/mailUnsubscribe?t=${t}>`)
      expect(scrubbed).not.toContain(t.split('.')[0])
    })
  })

  it('writes the activity once even if processMail runs again after sending', async () => {
    const { docs, db, send } = mailSetup()
    await processMail(db, 'm1', { now: NOW, send })
    await processMail(db, 'm1', { now: NOW + 1, send })
    expect(activities(docs)).toEqual(['lead_activities/mail-m1'])
    expect(JSON.stringify(docs.get('lead_activities/mail-m1'))).not.toContain(EMAIL)
  })
  it('sends to the lead email as it is at send time, and signs the token for it', async () => {
    const { docs, db, send } = mailSetup()
    docs.set('crm_leads/L1', { name: 'Ravi', email: 'New.Ravi@Example.com' })
    await processMail(db, 'm1', { now: NOW, send })
    const [, to, , , , options] = send.mock.calls[0] as [string, string, string, string, unknown, { headers: Record<string, string> }]
    expect(to).toBe('new.ravi@example.com')
    const key = (docs.get('integrations/mail') as Data).unsubscribeKey as string
    const url = /<(https:[^>]+)>/.exec(options.headers['List-Unsubscribe'])?.[1] as string
    expect(verifyUnsubscribe(key, new URL(url).searchParams.get('t'))).toEqual({ emailKey: emailKey('new.ravi@example.com'), leadId: 'L1' })
  })
  it('honours an opt-out written after queueing, including for the new address', async () => {
    const { docs, db, send } = mailSetup()
    docs.set(`mail_optouts/${emailKey(EMAIL)}`, { at: NOW - 1 })
    expect(await processMail(db, 'm1', { now: NOW, send })).toBe('held')
    expect(send).not.toHaveBeenCalled()
  })
  it('honours an opt-out written between a transient failure and the retry', async () => {
    const { docs, db } = mailSetup()
    const send = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockResolvedValue('gm-1')
    await processMail(db, 'm1', { now: NOW, send })
    await handleUnsubscribe(db, 'POST', signUnsubscribe((docs.get('integrations/mail') as Data).unsubscribeKey as string, { email: EMAIL, leadId: 'L1' }), NOW + 1)
    expect(await processMail(db, 'm1', { now: NOW + 60_000, send })).toBe('held')
    expect(outboxDoc(docs).reason).toBe('opted_out')
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('an explicit item.to wins over the lead email and is opt-out checked', async () => {
    const { db, send } = mailSetup({ item: { to: 'Other@Example.com' }, extra: { [`mail_optouts/${emailKey('other@example.com')}`]: {} } })
    expect(await processMail(db, 'm1', { now: NOW, send })).toBe('held')
  })
})

describe('flushMail (E2)', () => {
  it('only processes due queued items', async () => {
    const { docs, db, send } = mailSetup({ extra: { 'mail_outbox/future': queued({ sendAfter: NOW + 1 }), 'mail_outbox/sent': queued({ status: 'sent' }), 'mail_outbox/held': queued({ status: 'held' }), 'mail_outbox/edge': queued({ sendAfter: NOW }) } })
    expect(await flushMail(db, { now: NOW, send })).toBe(2)
    expect(outboxDoc(docs, 'future').status).toBe('queued')
    expect(outboxDoc(docs, 'held').status).toBe('held')
  })
  it('reclaims a sending item at exactly the 10-minute timeout, not one ms earlier, and does not resend it in the same run', async () => {
    const { docs, db, send } = mailSetup({ item: { status: 'sent' }, extra: { 'mail_outbox/stale': queued({ status: 'sending', claimedAt: NOW - 600_000 }), 'mail_outbox/fresh': queued({ status: 'sending', claimedAt: NOW - 599_999 }) } })
    expect(await flushMail(db, { now: NOW, send })).toBe(0)
    expect(outboxDoc(docs, 'stale')).toMatchObject({ status: 'queued', reason: 'retry', attempts: 1, sendAfter: NOW + 60_000 })
    expect(outboxDoc(docs, 'fresh').status).toBe('sending')
    expect(send).not.toHaveBeenCalled()
    expect(await flushMail(db, { now: NOW + 60_000, send })).toBe(1)
  })
  it('a stuck item past the last backoff fails instead of looping', async () => {
    const { docs, db, send } = mailSetup({ item: { status: 'sending', claimedAt: NOW - 600_000, attempts: BACKOFF_SECONDS.length } })
    await flushMail(db, { now: NOW, send })
    expect(outboxDoc(docs)).toMatchObject({ status: 'failed', reason: 'retries_exhausted' })
  })
  it('running twice, or alongside the trigger, sends each item once', async () => {
    const { docs, db, send } = mailSetup({ extra: { 'mail_outbox/m2': queued() } })
    await Promise.all([flushMail(db, { now: NOW, send }), processMail(db, 'm1', { now: NOW, send })])
    await flushMail(db, { now: NOW, send })
    expect(send).toHaveBeenCalledTimes(2)
    expect(docs.get(`mail_stats/${TODAY}`)).toEqual({ count: 2 })
    expect(activities(docs).sort()).toEqual(['lead_activities/mail-m1', 'lead_activities/mail-m2'])
  })
})

// ---------------------------------------------------------------- triggers
describe('email triggers (E3)', () => {
  const newLead = { id: 'n', kind: 'new_lead' as const }
  const wa = (id: string, extra: Partial<TemplateLite> = {}): TemplateLite => ({ id, name: id, channel: 'whatsapp', body: 'Hi {{name}}', api: { enabled: true, name: `n_${id}`, language: 'en' }, triggers: [], ...extra })
  const em = (id: string, extra: Partial<TemplateLite> = {}): TemplateLite => ({ id, name: id, channel: 'email', subject: 'Hello {{name}}', body: 'Dear {{name}}', triggers: [], ...extra })
  const setup = (templates: TemplateLite[], whatsapp: unknown, mail: unknown, leadSettings: Data = {}) => {
    const docs = new Map<string, Data>()
    docs.set('shared_documents/crm_settings', { doc: { whatsapp, mail } })
    docs.set('shared_documents/templates', { doc: { templates } })
    docs.set('shared_documents/lead_settings', { doc: leadSettings })
    return { docs, db: makeDb(docs).db }
  }
  const count = (docs: Map<string, Data>) => [[...docs.keys()].filter(p => p.startsWith('wa_outbox/')).length, [...docs.keys()].filter(p => p.startsWith('mail_outbox/')).length]
  const lead = { name: 'Asha', phone: '9876543210', project: 'Regal Park', source: 'Meta' }

  it.each([
    ['whatsapp off, email on', { enabled: false }, { enabled: true }, [0, 1]],
    ['whatsapp on, email off', { enabled: true }, { enabled: false }, [1, 0]],
    ['both on', { enabled: true }, { enabled: true }, [1, 1]],
    ['both off', { enabled: false }, { enabled: false }, [0, 0]],
    ['mail key missing (legacy settings)', { enabled: true }, undefined, [1, 0]],
  ])('new_lead with %s', async (_label, whatsapp, mail, expected) => {
    const { docs, db } = setup([wa('w', { triggers: [newLead] }), em('e', { triggers: [newLead] })], whatsapp, mail)
    await onLeadCreated(db, 'L1', lead, NOW)
    expect(count(docs)).toEqual(expected)
  })
  it.each([
    ['lead_status', { statuses: [{ id: 'won', autoTemplateId: 'w', autoEmailTemplateId: 'e' }] }],
    ['deal_stage', { dealStageRules: { Booked: { autoTemplateId: 'w', autoEmailTemplateId: 'e' } } }],
  ])('%s: email on and whatsapp off queues only the email', async (kind, leadSettings) => {
    const { docs, db } = setup([wa('w'), em('e')], { enabled: false }, { enabled: true }, leadSettings)
    if (kind === 'lead_status') await onLeadStatusChanged(db, 'L1', { status: 'new' }, { status: 'won', ...lead }, NOW)
    else await onDealStageChanged(db, 'D1', { stage: 'Lead' }, { stage: 'Booked', leadId: 'L1', customer: 'Asha' }, NOW)
    expect(count(docs)).toEqual([0, 1])
  })
  it('both auto templates set and both channels on fires both', async () => {
    const { docs, db } = setup([wa('w'), em('e')], { enabled: true }, { enabled: true }, { statuses: [{ id: 'won', autoTemplateId: 'w', autoEmailTemplateId: 'e' }] })
    expect(await onLeadStatusChanged(db, 'L1', { status: 'new' }, { status: 'won', ...lead }, NOW)).toBe(2)
    expect(count(docs)).toEqual([1, 1])
  })
  it('autoEmailTemplateId pointing at a whatsapp template, or a missing id, queues nothing for email', async () => {
    const { docs, db } = setup([wa('w')], { enabled: true }, { enabled: true }, { statuses: [{ id: 'won', autoEmailTemplateId: 'w' }, { id: 'lost', autoEmailTemplateId: 'nope' }] })
    await onLeadStatusChanged(db, 'L1', { status: 'new' }, { status: 'won' }, NOW)
    await onLeadStatusChanged(db, 'L1', { status: 'won' }, { status: 'lost' }, NOW)
    expect(count(docs)).toEqual([0, 0])
  })
  it('the same event firing twice gives the same mailOutboxId and queues once', async () => {
    const { docs, db } = setup([em('e', { triggers: [newLead] })], { enabled: false }, { enabled: true })
    expect(await onLeadCreated(db, 'L1', lead, NOW)).toBe(1)
    expect(await onLeadCreated(db, 'L1', lead, NOW + 5000)).toBe(0)
    const id = mailOutboxId(dedupeKeyOf('new_lead', 'L1', 'e', 'created'))
    expect([...docs.keys()].filter(p => p.startsWith('mail_outbox/'))).toEqual([`mail_outbox/${id}`])
    expect((docs.get(`mail_outbox/${id}`) as Data).createdAt).toBe(NOW)
  })
  it('the queued email doc is what processMail expects', async () => {
    const { docs, db } = setup([em('e', { triggers: [newLead] })], { enabled: false }, { enabled: true })
    await onLeadCreated(db, 'L1', lead, NOW)
    const [data] = [...docs.entries()].filter(([p]) => p.startsWith('mail_outbox/')).map(([, d]) => d)
    expect(data).toMatchObject({ leadId: 'L1', category: 'marketing', subject: 'Hello {{name}}', body: 'Dear {{name}}', status: 'queued', sendAfter: 0 })
    expect((data.context as Data).name).toBe('Asha')
    expect(data).not.toHaveProperty('to')
  })
  it.each([
    ['no subject', { subject: undefined }],
    ['blank subject', { subject: '   ' }],
    ['non-string subject', { subject: 7 as unknown as string }],
    ['blank body', { body: '\n ' }],
    ['channel in another case', { channel: 'Email' }],
  ])('an email template with %s is not live and queues nothing', async (_label, extra) => {
    const template = em('e', { triggers: [newLead], ...extra })
    expect(isLive(template, 'email')).toBe(false)
    expect(templateById([template], 'e', 'email')).toBeUndefined()
    const { docs, db } = setup([template], { enabled: false }, { enabled: true })
    await onLeadCreated(db, 'L1', lead, NOW)
    expect(count(docs)).toEqual([0, 0])
  })
  it('an email template does not need api.enabled; a whatsapp template still does', () => {
    expect(isLive(em('e', { api: { enabled: false } }), 'email')).toBe(true)
    expect(isLive(wa('w', { api: { enabled: false, name: 'x' } }))).toBe(false)
    expect(isLive(wa('w', { api: { enabled: true, name: '' } }))).toBe(false)
  })
  it('existing whatsapp behaviour: the default channel is whatsapp and email templates never reach wa_outbox', async () => {
    expect(matchTemplates([wa('w', { triggers: [newLead] }), em('e', { triggers: [newLead] })], 'new_lead').map(t => t.id)).toEqual(['w'])
    const { docs, db } = setup([wa('w', { triggers: [{ id: 'v', kind: 'site_visit', onScheduled: true }] }), em('e', { triggers: [{ id: 'v', kind: 'site_visit', onScheduled: true }] })], { enabled: true }, { enabled: false })
    docs.set('crm_leads/L1', lead)
    expect(await onVisitCreated(db, 'V1', { status: 'Scheduled', leadId: 'L1', when: '2026-12-22T05:00:00Z' }, NOW)).toBe(1)
    const [[path, data]] = [...docs.entries()].filter(([p]) => p.startsWith('wa_outbox/'))
    expect(path).toMatch(/^wa_outbox\/[0-9a-f]{40}$/)
    expect(data).toMatchObject({ template: { name: 'n_w' }, status: 'queued' })
  })
  it('email and whatsapp candidates from one template id never collide', () => {
    const key = dedupeKeyOf('new_lead', 'L1', 't', 'created')
    const item = buildMailOutbox({ dedupeKey: key, template: em('t'), event: 'payment_due', leadId: 'L1', context: blankContext() }, 1)
    expect(item.id).toBe(mailOutboxId(key))
    expect(item.data.category).toBe('utility')
  })
  it('reminders include live email templates and skip dead ones', () => {
    const trigger = { id: 'p', kind: 'payment_due' as const, daysBefore: 3 }
    const out = reminderCandidates({
      templates: [em('live', { triggers: [trigger] }), em('dead', { subject: '', triggers: [trigger] })],
      visits: [],
      payments: [{ payment: { id: 'P1', due: '2026-12-22', status: 'Pending' }, payer: { leadId: 'L1', context: blankContext() } }],
      now: NOW,
    })
    expect(out.map(c => c.template.id)).toEqual(['live'])
  })
})

// ---------------------------------------------------------------- handleUnsubscribe
describe('handleUnsubscribe (E4)', () => {
  const setup = (withKey = true, withLead = true) => {
    const docs = new Map<string, Data>()
    if (withKey) docs.set('integrations/mail', { unsubscribeKey: KEY })
    if (withLead) docs.set('crm_leads/L1', { name: 'Ravi', email: EMAIL })
    return { docs, db: makeDb(docs).db }
  }
  const token = (email = EMAIL, leadId = 'L1') => signUnsubscribe(KEY, { email, leadId })
  const snapshot = (docs: Map<string, Data>) => JSON.stringify([...docs.entries()])

  it('GET with a valid token writes nothing (scanner safe)', async () => {
    const { docs, db } = setup()
    const before = snapshot(docs)
    for (let i = 0; i < 3; i++) expect((await handleUnsubscribe(db, 'GET', token(), NOW)).status).toBe(200)
    expect(snapshot(docs)).toBe(before)
  })
  it('the confirm form posts the token back URL-encoded', async () => {
    const { db } = setup()
    const t = token()
    expect((await handleUnsubscribe(db, 'GET', t, NOW)).html).toContain(`action="?t=${encodeURIComponent(t)}"`)
  })
  it('POST is idempotent: repeated and concurrent posts give one opt-out and one activity', async () => {
    const { docs, db } = setup()
    const results = await Promise.all([handleUnsubscribe(db, 'POST', token(), NOW), handleUnsubscribe(db, 'POST', token(), NOW + 1)])
    expect(results.map(r => r.status)).toEqual([200, 200])
    expect((await handleUnsubscribe(db, 'POST', token(), NOW + 2)).status).toBe(200)
    expect([...docs.keys()].filter(p => p.startsWith('mail_optouts/'))).toEqual([`mail_optouts/${emailKey(EMAIL)}`])
    expect([...docs.keys()].filter(p => p.startsWith('lead_activities/'))).toHaveLength(1)
    expect(docs.get('crm_leads/L1')).toMatchObject({ emailOptOut: true })
  })
  // BUG (low): set() overwrites the opt-out on every repeat (mail clients retry one-click POSTs), so the original time is lost.
  it('a repeated POST keeps the first opt-out time', async () => {
    const { docs, db } = setup()
    await handleUnsubscribe(db, 'POST', token(), NOW)
    await handleUnsubscribe(db, 'POST', token(), NOW + DAY)
    expect(docs.get(`mail_optouts/${emailKey(EMAIL)}`)).toEqual({ at: NOW, leadId: 'L1' })
  })
  it.each(['HEAD', 'OPTIONS', 'PUT', 'DELETE', 'PATCH', 'get', 'post', ''])('%s returns 405 and touches nothing', async method => {
    const { docs, db } = setup(false)
    const before = snapshot(docs)
    const out = await handleUnsubscribe(db, method, token(), NOW)
    expect(out.status).toBe(405)
    expect(out.html).not.toContain(EMAIL)
    expect(snapshot(docs)).toBe(before)
  })
  it('a token for a missing lead still records the opt-out and does not create the lead', async () => {
    const { docs, db } = setup(true, false)
    expect((await handleUnsubscribe(db, 'POST', token(EMAIL, 'gone'), NOW)).status).toBe(200)
    expect(docs.get(`mail_optouts/${emailKey(EMAIL)}`)).toEqual({ at: NOW, leadId: 'gone' })
    expect(docs.has('crm_leads/gone')).toBe(false)
  })
  it('an uppercase address in the token opts out the same key processMail checks', async () => {
    const { docs, db } = setup()
    await handleUnsubscribe(db, 'POST', token('RAVI@EXAMPLE.COM'), NOW)
    expect(docs.has(`mail_optouts/${emailKey(EMAIL)}`)).toBe(true)
  })
  it('no page ever contains the address in plain text', async () => {
    const { db } = setup()
    const pages = [
      await handleUnsubscribe(db, 'GET', token('Ravi@Example.com'), NOW),
      await handleUnsubscribe(db, 'POST', token('Ravi@Example.com'), NOW),
      await handleUnsubscribe(db, 'GET', `${token()}x`, NOW),
      await handleUnsubscribe(db, 'POST', 'garbage', NOW),
    ]
    for (const page of pages) expect(page.html.toLowerCase()).not.toContain(EMAIL)
  })
  // BUG (low, privacy by design): the token body is base64url JSON of the address, and the confirm page (and every link) carries it.
  it('the confirm page does not carry the address in a recoverable form', async () => {
    const { db } = setup()
    const html = (await handleUnsubscribe(db, 'GET', token(), NOW)).html
    const bodies = html.match(/[A-Za-z0-9_-]{20,}/g) ?? []
    for (const b of bodies) expect(Buffer.from(b, 'base64url').toString('utf8')).not.toContain(EMAIL)
  })
  it.each([
    ['tampered', () => token().replace(/^./, c => (c === 'e' ? 'f' : 'e'))],
    ['truncated', () => token().slice(0, -3)],
    ['wrong key', () => signUnsubscribe(newUnsubscribeKey(), { email: EMAIL, leadId: 'L1' })],
    ['empty', () => ''],
    ['non-base64', () => '<script>.alert'],
  ])('a %s token returns the generic 400 page and writes nothing', async (_label, make) => {
    const { docs, db } = setup()
    const before = snapshot(docs)
    for (const method of ['GET', 'POST']) {
      const out = await handleUnsubscribe(db, method, make(), NOW)
      expect(out.status).toBe(400)
      expect(out.html).toContain('This link is not valid')
      expect(out.html).not.toContain('<script>')
    }
    expect(snapshot(docs)).toBe(before)
  })
  it('with no key stored, GET and POST return 400 and never create one', async () => {
    const { docs, db } = setup(false)
    for (const method of ['GET', 'POST']) expect((await handleUnsubscribe(db, method, token(), NOW)).status).toBe(400)
    expect(docs.has('integrations/mail')).toBe(false)
    expect([...docs.keys()].filter(p => p.startsWith('mail_optouts/'))).toEqual([])
  })
  it('an empty-string key counts as missing', async () => {
    const { docs, db } = setup(false)
    docs.set('integrations/mail', { unsubscribeKey: '' })
    expect((await handleUnsubscribe(db, 'POST', signUnsubscribe('', { email: EMAIL, leadId: 'L1' }), NOW)).status).toBe(400)
    expect(docs.get('integrations/mail')).toEqual({ unsubscribeKey: '' })
  })
})
