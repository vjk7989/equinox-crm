import { describe, expect, it } from 'vitest'
import { DEFAULT_MAIL } from '../../../functions/src/mailSettings'
import { friendlyMailError, mailProblems } from './MailSection'

describe('mailProblems', () => {
  it('accepts the defaults', () => expect(mailProblems(DEFAULT_MAIL)).toEqual([]))
  it('requires a workspace sender', () => {
    expect(mailProblems({ ...DEFAULT_MAIL, sender: 'me@gmail.com' }).join()).toMatch(/@sterlitee.com/)
    expect(mailProblems({ ...DEFAULT_MAIL, sender: '' })).toHaveLength(1)
  })
  it('checks reply-to, cap and marketing limit', () => {
    expect(mailProblems({ ...DEFAULT_MAIL, replyTo: 'nope' }).join()).toMatch(/reply-to/)
    expect(mailProblems({ ...DEFAULT_MAIL, dailyCap: 0 }).join()).toMatch(/Daily cap/)
    expect(mailProblems({ ...DEFAULT_MAIL, dailyCap: NaN }).join()).toMatch(/Daily cap/)
    expect(mailProblems({ ...DEFAULT_MAIL, perLeadMarketingPerWeek: 15 }).join()).toMatch(/per week/)
    expect(mailProblems({ ...DEFAULT_MAIL, senderName: ' ' }).join()).toMatch(/sender name/)
  })
})

describe('friendlyMailError', () => {
  it('shows the delegation message and hides other details', () => {
    expect(friendlyMailError({ code: 'functions/failed-precondition', message: 'Delegation not authorised (add gmail.send scope)' })).toBe('Delegation not authorised (add gmail.send scope)')
    expect(friendlyMailError({ code: 'functions/permission-denied', message: 'Admins only' })).toMatch(/Only admins/)
    expect(friendlyMailError(new Error('token xyz'))).not.toMatch(/xyz/)
  })
})
