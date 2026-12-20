import { accessTokenFor, fail, forgetToken, send } from './calendarApi'

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.send'
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'

export type MailAttachment = { filename: string; contentType: string; data: Uint8Array }
// Marketing mail needs a display name, a reply address and List-Unsubscribe headers; HR mail passes none of them.
export type MailOptions = { fromName?: string; replyTo?: string; headers?: Record<string, string> }

const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim()
const base64Lines = (data: Uint8Array | string) => (Buffer.from(data).toString('base64').match(/.{1,76}/g) ?? []).join('\r\n')
// Non-ASCII subjects and file names need RFC 2047 encoded words.
// Each word is at most 75 characters (45 bytes of text), split only between characters, and words are folded onto continuation lines.
// A very long plain subject is encoded too, so no header line passes 998 characters.
const MAX_WORD_BYTES = 45
const encodedWord = (value: string) => {
  if (/^[\x20-\x7e]*$/.test(value) && value.length <= 900) return value
  const words: string[] = []
  let chunk = ''
  for (const char of value) {
    if (chunk && Buffer.byteLength(chunk + char, 'utf8') > MAX_WORD_BYTES) {
      words.push(chunk)
      chunk = ''
    }
    chunk += char
  }
  if (chunk) words.push(chunk)
  return words.map(word => `=?UTF-8?B?${Buffer.from(word, 'utf8').toString('base64')}?=`).join('\r\n ')
}

// ASCII names are quoted (commas and dots are not legal in a bare display name); others become an encoded word.
const displayName = (name: string) => {
  const clean = oneLine(name).replace(/["\\]/g, '')
  return /^[\x20-\x7e]*$/.test(clean) ? `"${clean}"` : encodedWord(clean)
}

export function buildMime(from: string, to: string, subject: string, html: string, attachments: MailAttachment[] = [], boundary = `crm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`, options: MailOptions = {}): string {
  const parts = [
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(html),
    ...attachments.flatMap(file => {
      const name = encodedWord(oneLine(file.filename))
      return [`--${boundary}`, `Content-Type: ${oneLine(file.contentType)}; name="${name}"`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; filename="${name}"`, '', base64Lines(file.data)]
    }),
    `--${boundary}--`,
    '',
  ]
  const fromHeader = options.fromName ? `${displayName(options.fromName)} <${oneLine(from)}>` : oneLine(from)
  const extra = [...(options.replyTo ? [`Reply-To: ${oneLine(options.replyTo)}`] : []), ...Object.entries(options.headers ?? {}).filter(([name]) => /^[A-Za-z][A-Za-z0-9-]*$/.test(name)).map(([name, value]) => `${name}: ${oneLine(value)}`)]
  const headers = [`From: ${fromHeader}`, `To: ${oneLine(to)}`, `Subject: ${encodedWord(oneLine(subject))}`, ...extra, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`]
  return [...headers, '', ...parts].join('\r\n')
}

// Sends as `from` through domain-wide delegation. Failures use the same permanent/transient split as Calendar.
export async function sendMail(from: string, to: string, subject: string, html: string, attachments: MailAttachment[] = [], options: MailOptions = {}): Promise<string> {
  const raw = Buffer.from(buildMime(from, to, subject, html, attachments, undefined, options), 'utf8').toString('base64url')
  const attempt = async () => {
    const token = await accessTokenFor(from, GMAIL_SCOPE)
    return send(SEND_URL, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ raw }) }, 'Sending the email')
  }
  let response = await attempt()
  if (response.status === 401) {
    forgetToken(from, GMAIL_SCOPE)
    response = await attempt()
  }
  if (!response.ok) return fail(response, 'Sending the email')
  return String(((await response.json().catch(() => ({}))) as { id?: string }).id ?? '')
}
