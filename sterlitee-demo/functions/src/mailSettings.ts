// Pure email settings (no Node imports) so the browser bundle can share it; the Node-side helpers live in mailLib.
export type MailSettings = {
  enabled: boolean
  sender: string
  senderName: string
  replyTo: string
  dailyCap: number
  perLeadMarketingPerWeek: number
  footerHtml: string
  unsubscribeText: string
}

export const MAIL_DOMAIN = 'sterlitee.com'
export const DEFAULT_MAIL: MailSettings = {
  enabled: false,
  sender: `info@${MAIL_DOMAIN}`,
  senderName: 'Sterlitee Regal Park',
  replyTo: '',
  dailyCap: 300,
  perLeadMarketingPerWeek: 2,
  footerHtml: '',
  unsubscribeText: 'Unsubscribe',
}

export const isEmail = (value: unknown): value is string => typeof value === 'string' && value.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/.test(value)

const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, max) : '')
const whole = (value: unknown, fallback: number, min: number, max: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback)
// Out-of-range numbers are pulled into range; anything that is not a number falls back.
const clamped = (value: unknown, fallback: number, min: number, max: number): number => (typeof value === 'number' && !Number.isNaN(value) ? Math.min(max, Math.max(min, Math.floor(value))) : fallback)

const ALLOWED_TAGS = new Set(['a', 'b', 'strong', 'i', 'em', 'br', 'p', 'span', 'small'])
const SAFE_HREF = /^(https?:\/\/|mailto:)[^\s"'<>`]*$/i
// Tags whose content is dangerous too, so the text inside goes with them (an unclosed one takes the rest of the footer).
const BLOCKS = /<\s*(script|style|iframe|object|embed)\b[\s\S]*?(<\s*\/\s*\1\s*>|$)/gi
const TAG = /<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>/g

// Allow-list sanitiser: other tags are dropped but their text kept; only href on <a> survives, only for http(s) and mailto.
// Removing a tag can join the pieces around it into a new tag, so it repeats until nothing changes; a stray "<" is escaped last.
function cleanFooter(html: string): string {
  const pass = (input: string) =>
    input.replace(BLOCKS, '').replace(TAG, (_whole, slash: string, rawName: string, attributes: string) => {
      const name = rawName.toLowerCase()
      if (!ALLOWED_TAGS.has(name)) return ''
      if (slash) return `</${name}>`
      if (name === 'a') {
        const href = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes)
        const value = (href?.[1] ?? href?.[2] ?? href?.[3] ?? '').trim()
        return SAFE_HREF.test(value) ? `<a href="${value}">` : '<a>'
      }
      return `<${name}>`
    })
  let out = html
  for (let round = 0; round < 20; round++) {
    const next = pass(out)
    if (next === out) break
    out = next
  }
  return out.replace(/<(?!\/?(?:a|b|strong|i|em|br|p|span|small)(?: href="[^"<>]*")?>)/g, '&lt;')
}

export function sanitizeMail(raw: unknown): MailSettings {
  const rec = (typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>
  const sender = str(rec.sender, 254).toLowerCase()
  const replyTo = str(rec.replyTo, 254)
  const footer = typeof rec.footerHtml === 'string' ? cleanFooter(rec.footerHtml.trim().slice(0, 2000)).trim() : ''
  return {
    enabled: rec.enabled === true,
    sender: isEmail(sender) && sender.endsWith(`@${MAIL_DOMAIN}`) ? sender : DEFAULT_MAIL.sender,
    senderName: str(rec.senderName, 80) || DEFAULT_MAIL.senderName,
    replyTo: isEmail(replyTo) ? replyTo : '',
    dailyCap: clamped(rec.dailyCap, DEFAULT_MAIL.dailyCap, 1, 1900),
    perLeadMarketingPerWeek: whole(rec.perLeadMarketingPerWeek, DEFAULT_MAIL.perLeadMarketingPerWeek, 0, 14),
    footerHtml: footer,
    unsubscribeText: str(rec.unsubscribeText, 60) || DEFAULT_MAIL.unsubscribeText,
  }
}
