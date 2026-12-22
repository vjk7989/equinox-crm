import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../auth/activityLog', () => ({ logAudit: vi.fn() }))
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {} }))

import { DEFAULT_LISTS } from '../../functions/src/crm/listsLib'
import { DEFAULT_SECURITY } from '../../functions/src/security/securitySettingsLib'
import type { Lead } from '../data'
import { CrmContext, type CrmValue } from './context'
import { CrmSettingsContext, DEFAULT_CRM_SETTINGS } from './crmSettings'
import { leadColumns, toCsv } from './csvExport'
import { DEFAULT_STATUSES } from './leadStatuses'
import { PhoneText, isPhoneMasked, maskPhone } from './mask'

describe('maskPhone', () => {
  it.each([['9876543210', '98xxxxxx10'], ['+91 98765 43210', '98xxxxxx10'], ['12345', 'xxxxx'], ['', ''], ['—', '—']])('%s -> %s', (given, shown) => {
    expect(maskPhone(given)).toBe(shown)
  })
})

describe('isPhoneMasked', () => {
  it('masks only the listed role ids, custom ones included, and never admin', () => {
    expect(isPhoneMasked(['admin', 'tele-caller'], 'tele-caller')).toBe(true)
    expect(isPhoneMasked(['admin', 'tele-caller'], 'admin')).toBe(false)
    expect(isPhoneMasked([], 'executive')).toBe(false)
  })
})

describe('PhoneText', () => {
  const show = (roleId: string, revealFor?: string) => renderToString(createElement(CrmSettingsContext.Provider, { value: { ...DEFAULT_CRM_SETTINGS, security: { ...DEFAULT_SECURITY, maskedRoles: ['executive'] } } },
    createElement(CrmContext.Provider, { value: { role: { id: roleId } } as unknown as CrmValue }, createElement(PhoneText, { value: '9876543210', revealFor }))))
  it('masks for a listed role, with Reveal only where a record is named', () => {
    expect(show('executive')).toContain('98xxxxxx10')
    expect(show('executive')).not.toContain('Reveal')
    expect(show('executive', 'leads L1')).toContain('Reveal')
    expect(show('admin', 'leads L1')).toBe('9876543210')
  })
  it('the lead CSV masks the phone column only when asked', () => {
    const csv = (maskPhones: boolean) => toCsv(leadColumns({ lists: DEFAULT_LISTS, statuses: DEFAULT_STATUSES, maskPhones }), [{ id: 'L1', phone: '9876543210' } as unknown as Lead])
    expect(csv(true)).toContain('98xxxxxx10')
    expect(csv(true)).not.toContain('9876543210')
    expect(csv(false)).toContain('9876543210')
  })
})
