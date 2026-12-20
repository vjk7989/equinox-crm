import { describe, expect, it } from 'vitest'
import { DEFAULT_MAIL, emailKey, escapeHtml, newUnsubscribeKey, renderEmail, sanitizeMail, signUnsubscribe, verifyUnsubscribe } from './mailLib'
import { blankContext } from './waTriggerLib'

describe('sanitizeMail', () => {
  it('defaults to disabled with info@sterlitee.com', () => {
    for (const raw of [undefined, null, 5, 'x', [], {}]) expect(sanitizeMail(raw)).toEqual(DEFAULT_MAIL)
    expect(DEFAULT_MAIL).toMatchObject({ enabled: false, sender: 'info@sterlitee.com', dailyCap: 300, perLeadMarketingPerWeek: 2 })
  })
  it('accepts only @sterlitee.com senders', () => {
    expect(sanitizeMail({ sender: 'Sales@Sterlitee.com' }).sender).toBe('sales@sterlitee.com')
    for (const sender of ['x@gmail.com', 'a@evil.sterlitee.com.au', 'a@sterlitee.com.evil.io', 'sterlitee.com', '@sterlitee.com', 'a b@sterlitee.com']) expect(sanitizeMail({ sender }).sender).toBe(DEFAULT_MAIL.sender)
  })
  it('clamps caps, validates replyTo, strips scripts from the footer', () => {
    const mail = sanitizeMail({ enabled: true, dailyCap: 99999, perLeadMarketingPerWeek: -1, replyTo: 'nope', footerHtml: 'Hi<script>alert(1)</script> there', unsubscribeText: '  ' })
    expect(mail).toMatchObject({ enabled: true, dailyCap: 1900, perLeadMarketingPerWeek: 2, replyTo: '', footerHtml: 'Hi there', unsubscribeText: 'Unsubscribe' })
    expect(sanitizeMail({ replyTo: 'a@b.co' }).replyTo).toBe('a@b.co')
    expect(sanitizeMail({ enabled: 'true' }).enabled).toBe(false)
  })
})

describe('footer allow-list', () => {
  const footer = (footerHtml: string) => sanitizeMail({ footerHtml }).footerHtml
  it('keeps allowed tags, strips every other tag but keeps its text, and drops style and on* attributes', () => {
    expect(footer('<div style="x" onclick="y"><span class="c" style="color:red">Hi</span> <u>there</u></div>')).toBe('<span>Hi</span> there')
    expect(footer('<img src=x onerror=alert(1)>ok')).toBe('ok')
  })
  it('keeps only http, https and mailto hrefs on links', () => {
    expect(footer('<a href="https://x.io/a?b=1" onclick="z">x</a>')).toBe('<a href="https://x.io/a?b=1">x</a>')
    expect(footer('<a href=mailto:a@b.co>m</a>')).toBe('<a href="mailto:a@b.co">m</a>')
    expect(footer('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>')
    expect(footer('<a href="data:text/html,x">x</a>')).toBe('<a>x</a>')
    expect(footer('<b href="https://x.io">b</b>')).toBe('<b>b</b>')
  })
  it('escapes a stray < and reaches a fixed point', () => {
    expect(footer('1 < 2 <b>x</b>')).toBe('1 &lt; 2 <b>x</b>')
    const once = footer('<scr<script></script>ipt>alert(1)</script><<b>b</b>')
    expect(footer(once)).toBe(once)
  })
})

describe('unsubscribe token', () => {
  const key = newUnsubscribeKey()
  it('round-trips and carries the address key, not the address', () => {
    expect(verifyUnsubscribe(key, signUnsubscribe(key, { email: 'A@B.co', leadId: 'L1' }))).toEqual({ emailKey: emailKey('a@b.co'), leadId: 'L1' })
  })
  it('rejects tampered, wrong-key, malformed and non-string tokens', () => {
    const token = signUnsubscribe(key, { email: 'a@b.co', leadId: 'L1' })
    const [body, sig] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ e: 'x@y.co', l: 'L1' })).toString('base64url')
    for (const bad of [`${forged}.${sig}`, `${body}.${sig}x`, `${body}.`, body, '', '..', 5, null, undefined, 'a.b.c']) expect(verifyUnsubscribe(key, bad)).toBeNull()
    expect(verifyUnsubscribe(newUnsubscribeKey(), token)).toBeNull()
    expect(verifyUnsubscribe('', token)).toBeNull()
  })
  it('keys are random and 64 hex chars; emailKey ignores case and space and hides the address', () => {
    expect(key).toMatch(/^[0-9a-f]{64}$/)
    expect(newUnsubscribeKey()).not.toBe(key)
    expect(emailKey(' A@B.co ')).toBe(emailKey('a@b.co'))
    expect(emailKey('a@b.co')).not.toContain('b.co')
  })
})

describe('renderEmail', () => {
  const ctx = blankContext({ name: '<b>Ravi & Co</b>', project: 'Regal Park' })
  it('escapes merge values and template text, adds footer link', () => {
    const { subject, html } = renderEmail({ subject: 'Hi {{first_name}}\r\nBcc: x', body: 'Dear {{name}},\n1 < 2 at {{project}}. {{unsubscribe_url}}' }, ctx, 'https://x.io/u?t=a&b="', { footerHtml: 'Foot', unsubscribeText: 'Leave <now>' })
    expect(subject).not.toMatch(/[\r\n]/)
    expect(html).toContain('Dear &lt;b&gt;Ravi &amp; Co&lt;/b&gt;,<br>1 &lt; 2 at Regal Park.')
    expect(html).not.toContain('<b>')
    expect(html).toContain('https://x.io/u?t=a&amp;b=&quot;')
    expect(html).toContain('Foot<br><a href="https://x.io/u?t=a&amp;b=&quot;">Leave &lt;now&gt;</a>')
    expect(html).not.toContain('{{')
  })
  it('keeps the unsubscribe link even when the template has none', () => {
    expect(renderEmail({ subject: 's', body: 'b' }, ctx, 'https://x.io/u').html).toContain('<a href="https://x.io/u">Unsubscribe</a>')
  })
  it('escapeHtml covers all five characters', () => {
    expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;')
  })
})
