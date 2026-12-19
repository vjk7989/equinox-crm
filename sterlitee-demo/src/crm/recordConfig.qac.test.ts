import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { DEAL_CONFIG, LEAD_CONFIG, dateWindow, dateWindowProblem, findDuplicateEmail, lastContactProblem } from './recordConfig'

// C3/C4: lead follow-up/revisit dates run from today to +1 year (IST); invalid emails rejected;
// the last phone/email cannot be cleared; a duplicate email warns but never blocks.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const ist = (isoLocal: string) => new Date(`${isoLocal}+05:30`)
const originalTz = process.env.TZ
afterEach(() => { if (originalTz === undefined) delete process.env.TZ; else process.env.TZ = originalTz })

describe('dateWindow (IST)', () => {
  it('min is today and max is the same day next year', () => expect(dateWindow(ist('2026-12-19T10:00:00'))).toEqual({ min: '2026-12-19', max: '2027-12-19' }))
  it('11:30 pm IST is still today', () => expect(dateWindow(ist('2026-12-19T23:30:00')).min).toBe('2026-12-19'))
  it('00:30 am IST is the new day', () => expect(dateWindow(ist('2026-12-20T00:30:00')).min).toBe('2026-12-20'))
  it('year end rolls over', () => expect(dateWindow(ist('2026-12-31T23:59:00'))).toEqual({ min: '2026-12-31', max: '2027-12-31' }))
  it('leap day: max is 28 Feb next year, not 1 Mar', () => expect(dateWindow(ist('2028-02-29T09:00:00'))).toEqual({ min: '2028-02-29', max: '2029-02-28' }))
  it('28 Feb before a leap year: max is 28 Feb', () => expect(dateWindow(ist('2027-02-28T09:00:00')).max).toBe('2028-02-28'))

  it('uses IST even when the device clock is in UTC (00:30 IST = 19:00 UTC previous day)', () => {
    process.env.TZ = 'UTC'
    expect(dateWindow(ist('2026-12-20T00:30:00')).min).toBe('2026-12-20')
  })
  it('uses IST even when the device clock is in New York', () => {
    process.env.TZ = 'America/New_York'
    expect(dateWindow(ist('2026-12-19T23:30:00')).min).toBe('2026-12-19')
  })
})

describe('dateWindowProblem', () => {
  const now = ist('2026-12-19T23:30:00')
  it('exactly today passes', () => expect(dateWindowProblem('2026-12-19', now)).toBe(''))
  it('exactly +1 year passes', () => expect(dateWindowProblem('2027-12-19', now)).toBe(''))
  it('yesterday fails', () => expect(dateWindowProblem('2026-12-18', now)).toBe('Date must be from today to one year ahead'))
  it('+1 year +1 day fails', () => expect(dateWindowProblem('2027-12-20', now)).toBe('Date must be from today to one year ahead'))
  it('empty (cleared) passes', () => expect(dateWindowProblem('', now)).toBe(''))
  it('garbage text fails', () => expect(dateWindowProblem('not-a-date', now)).not.toBe(''))
  it('leap day today + 1 year boundary: 2029-02-28 passes, 2029-03-01 fails', () => {
    const leap = ist('2028-02-29T12:00:00')
    expect(dateWindowProblem('2029-02-28', leap)).toBe('')
    expect(dateWindowProblem('2029-03-01', leap)).not.toBe('')
  })
})

describe('legacy dates and windowing on the record page', () => {
  const page = read('../pages/RecordPage.tsx')
  it('only lead follow-up and revisit dates are windowed', () => expect(page).toMatch(/const windowed = lead && \(field\.key === 'followUpDate' \|\| field\.key === 'revisitDate'\)/))
  it('a stored legacy date is shown as-is (value is the stored value, not cleared)', () => expect(page).toMatch(/type="date"[^\n]*value=\{String\(value \?\? ''\)\}/))
  it('an out-of-window edit is refused and not saved', () => expect(page).toMatch(/const problem = windowed \? dateWindowProblem\(next\) : ''[\s\S]{0,140}if \(!problem\) patch/))
})

describe('email validation', () => {
  const leadEmail = LEAD_CONFIG.details.find(field => 'key' in field && field.key === 'email') as { validate?: (value: string) => string }
  const dealEmail = DEAL_CONFIG.details.find(field => 'key' in field && field.key === 'email') as { validate?: (value: string) => string }
  it.each(['a@b.co', 'Ravi.K+crm@Example.COM', 'x@sub.domain.in'])('%s is accepted', email => expect(leadEmail.validate?.(email)).toBe(''))
  it.each(['plain', 'a@b', '@b.co', 'a b@c.co', 'a@b .co', 'a@@b.co'])('%s is rejected', email => expect(leadEmail.validate?.(email)).toBe('Enter a valid email address'))
  it('empty email is allowed (optional)', () => expect(leadEmail.validate?.('')).toBe(''))
  it('unicode local part / IDN domain is accepted', () => expect(leadEmail.validate?.('रवि@उदाहरण.भारत')).toBe(''))
  it('deal email uses the same rule', () => expect(dealEmail.validate?.('bad')).toBe('Enter a valid email address'))
  it('the New Lead form rejects an invalid email too', () => {
    const app = read('../App.tsx')
    const leadsBranch = app.slice(app.indexOf("if (cfg.id === 'leads') {", app.indexOf('function validate(')), app.indexOf("if (cfg.id === 'deals') {", app.indexOf('function validate(')))
    expect(leadsBranch).toMatch(/validEmail/)
  })
})

describe('lastContactProblem', () => {
  it('clearing phone when email is blank is refused', () => expect(lastContactProblem({ phone: '9876543210', email: '' }, 'phone', '')).toBe('Keep a phone or an email'))
  it('clearing email when phone is blank is refused', () => expect(lastContactProblem({ email: 'a@b.co' }, 'email', '')).toBe('Keep a phone or an email'))
  it('whitespace-only counts as clearing', () => expect(lastContactProblem({ phone: '9876543210' }, 'phone', '   ')).toBe('Keep a phone or an email'))
  it('legacy "undefined"/"null" text counts as blank', () => {
    expect(lastContactProblem({ phone: '1', email: 'undefined' }, 'phone', '')).toBe('Keep a phone or an email')
    expect(lastContactProblem({ email: 'a@b.co', phone: 'null' }, 'email', '')).toBe('Keep a phone or an email')
  })
  it('clearing phone while an email exists is allowed', () => expect(lastContactProblem({ phone: '1', email: 'a@b.co' }, 'phone', '')).toBe(''))
  it('clearing email while a phone exists is allowed', () => expect(lastContactProblem({ phone: '9876543210', email: 'a@b.co' }, 'email', '')).toBe(''))
  it('changing (not clearing) is always allowed', () => expect(lastContactProblem({}, 'phone', '9876543210')).toBe(''))
  it('a whitespace-only other contact does not count as a way to reach the lead', () => expect(lastContactProblem({ phone: '1', email: '   ' }, 'phone', '')).toBe('Keep a phone or an email'))
})

describe('findDuplicateEmail (warning only)', () => {
  const leads = [{ id: 'L-1', name: 'Asha', email: ' Asha.R@Mail.com ' }, { id: 'L-2', name: 'Bina', email: 'bina+crm@mail.com' }, { id: 'L-3', name: 'NoMail' }]
  it('case and spaces are ignored', () => expect(findDuplicateEmail('asha.r@MAIL.com  ', leads)?.id).toBe('L-1'))
  it('the lead itself is excluded', () => expect(findDuplicateEmail('asha.r@mail.com', leads, 'L-1')).toBeUndefined())
  it('plus addressing is a different address', () => expect(findDuplicateEmail('bina@mail.com', leads)).toBeUndefined())
  it('plus address matches exactly with different case', () => expect(findDuplicateEmail('BINA+CRM@mail.com', leads)?.id).toBe('L-2'))
  it('blank email never matches leads without email', () => {
    expect(findDuplicateEmail('', leads)).toBeUndefined()
    expect(findDuplicateEmail('   ', leads)).toBeUndefined()
  })
  it('legacy "undefined" text emails do not match each other', () => expect(findDuplicateEmail('undefined', [{ id: 'L-9', email: 'undefined' }])).toBeUndefined())
  it('empty lead list gives undefined', () => expect(findDuplicateEmail('a@b.co', [])).toBeUndefined())

  const app = read('../App.tsx')
  const page = read('../pages/RecordPage.tsx')
  it('record page passes non-archived store.leads and shows it as a warning, not an error', () => {
    expect(app).toMatch(/<RecordPage[^\n]*leads=\{store\.leads\}/)
    expect(page).toMatch(/warning=\{duplicate \? [^\n]*duplicateEmail \? `Another lead \(\$\{duplicateEmail\.name\}\) has this email`/)
  })
  it('new-lead form shows the duplicate as muted text and validate() does not block on it', () => {
    expect(app).toMatch(/findDuplicateEmail\(String\(v\.email\), existing\) && <em className="muted">/)
    expect(app.slice(app.indexOf('function validate('), app.indexOf('const INPUT_TYPES'))).not.toMatch(/findDuplicateEmail/)
  })
})
