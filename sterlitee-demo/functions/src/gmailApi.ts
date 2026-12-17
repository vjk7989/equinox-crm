import { accessTokenFor, fail, forgetToken, send } from './calendarApi'

const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.send'
const SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send'

export type MailAttachment = { filename: string; contentType: string; data: Uint8Array }

const oneLine = (value: string) => value.replace(/[\r\n]+/g, ' ').trim()
const base64Lines = (data: Uint8Array | string) => (Buffer.from(data).toString('base64').match(/.{1,76}/g) ?? []).join('\r\n')
// Non-ASCII subjects and file names need RFC 2047 encoded words.
const encodedWord = (value: string) => (/^[\x20-\x7e]*$/.test(value) ? value : `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`)

export function buildMime(from: string, to: string, subject: string, html: string, attachments: MailAttachment[] = [], boundary = `crm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`): string {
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
  const headers = [`From: ${oneLine(from)}`, `To: ${oneLine(to)}`, `Subject: ${encodedWord(oneLine(subject))}`, 'MIME-Version: 1.0', `Content-Type: multipart/mixed; boundary="${boundary}"`]
  return [...headers, '', ...parts].join('\r\n')
}

// Sends as `from` through domain-wide delegation. Failures use the same permanent/transient split as Calendar.
export async function sendMail(from: string, to: string, subject: string, html: string, attachments: MailAttachment[] = []): Promise<string> {
  const raw = Buffer.from(buildMime(from, to, subject, html, attachments), 'utf8').toString('base64url')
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
