import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { sanitizeCommission, type CommissionSettings } from '../../../functions/src/crm/commissionLib'
import { DEFAULT_CRM_SETTINGS } from '../../crm/crmSettings'
import { CommissionSection } from './CommissionSection'
import { draftErrors, draftOf, newRule, settingsOf, sharedScope, specificity } from './commissionForm'

const filled = (): CommissionSettings => sanitizeCommission({
  rules: [
    { id: 'rule-1', partnerId: '*', projectId: '*', basis: 'agreement', kind: 'percent', rateBp: 200 },
    { id: 'rule-2', partnerId: 'cp1', projectId: 'p1', basis: 'receipts', kind: 'flat', flatPaise: 12345600, active: false },
    { id: 'rule-3', partnerId: 'cp1', projectId: '*', basis: 'agreement', kind: 'slab', slabs: [{ fromCount: 1, rateBp: 150 }, { fromCount: 3, flatPaise: 5000000 }] },
  ],
  clawback: { enabled: true, mode: 'percent', rateBp: 5000 },
})

describe('commission form', () => {
  it('starts with no rule and shows the hint', () => {
    const empty = sanitizeCommission(undefined)
    expect(empty.rules).toEqual([])
    expect(settingsOf(draftOf(empty))).toEqual(empty)
    const html = renderToStaticMarkup(createElement(CommissionSection, { settings: DEFAULT_CRM_SETTINGS, save: () => {}, notify: () => {}, roles: [] }))
    expect(html).toContain('Add a rule to start paying commission')
  })
  it('shows the three eligibility toggles and round-trips a switched-off one', () => {
    const html = renderToStaticMarkup(createElement(CommissionSection, { settings: DEFAULT_CRM_SETTINGS, save: () => {}, notify: () => {}, roles: [] }))
    for (const label of ['Agreement signed', "KYC is valid", "invoice is received"]) expect(html).toContain(label)
    expect(html).not.toContain('These conditions are fixed')
    const off = sanitizeCommission({ eligibility: { invoiceReceived: false } })
    expect(draftOf(off).eligibility).toEqual({ agreementSigned: true, kycValid: true, invoiceReceived: false })
    expect(settingsOf(draftOf(off)).eligibility).toEqual({ agreementSigned: true, kycValid: true, invoiceReceived: false })
  })
  it('round-trips rules and clawback unchanged, archived rules included', () => {
    const settings = filled()
    expect(settingsOf(draftOf(settings))).toEqual(settings)
    expect(settingsOf(draftOf(settings)).rules[1].active).toBe(false)
  })
  it('stores % as basis points and rupees as paise exactly', () => {
    const draft = draftOf(filled())
    draft.rules[0].rate = '0.5'
    draft.rules[1].flat = '1,234.56'
    const out = settingsOf(draft)
    expect(out.rules[0].rateBp).toBe(50)
    expect(out.rules[1].flatPaise).toBe(123456)
  })
  it('rejects a negative rate, a rate over 100% and a bad amount', () => {
    const draft = draftOf(filled())
    draft.rules[0].rate = '-1'
    expect(draftErrors(draft).join('|')).toContain('Rule 1 rate: a rate cannot be negative')
    draft.rules[0].rate = '100.5'
    expect(draftErrors(draft).join('|')).toContain('over 100%')
    draft.rules[0].rate = ''
    expect(draftErrors(draft).join('|')).toContain('enter a percentage')
    draft.rules[0].rate = '2'
    draft.rules[1].flat = 'lots'
    expect(draftErrors(draft).join('|')).toContain('Rule 2 flat amount')
  })
  it('checks slabs', () => {
    const draft = draftOf(filled())
    draft.rules[2].slabs[1].fromCount = '1'
    expect(draftErrors(draft).join('|')).toContain('two slabs start at the same villa number')
    draft.rules[2].slabs[1].fromCount = '0'
    expect(draftErrors(draft).join('|')).toContain('slab 2: "from villa number"')
    draft.rules[2].slabs = []
    expect(draftErrors(draft).join('|')).toContain('add at least one slab')
  })
  it('sorts slabs on save', () => {
    const draft = draftOf(filled())
    draft.rules[2].slabs = [draft.rules[2].slabs[1], draft.rules[2].slabs[0]]
    expect(settingsOf(draft).rules[2].slabs?.map(slab => slab.fromCount)).toEqual([1, 3])
  })
  it('checks the clawback share', () => {
    const draft = draftOf(filled())
    draft.clawback.rate = '150'
    expect(draftErrors(draft).join('|')).toContain('Clawback share')
    draft.clawback.mode = 'full'
    expect(draftErrors(draft)).toEqual([])
    expect(settingsOf(draft).clawback).toEqual({ enabled: true, mode: 'full', rateBp: 10000 })
  })
  it('hints at specificity and flags a shadowed rule', () => {
    expect(specificity({ partnerId: 'a', projectId: 'b' }).score).toBe(3)
    expect(specificity({ partnerId: 'a', projectId: '*' }).score).toBe(2)
    expect(specificity({ partnerId: '*', projectId: 'b' }).score).toBe(1)
    expect(specificity({ partnerId: '*', projectId: '*' }).score).toBe(0)
    const draft = draftOf(filled())
    draft.rules.push({ ...newRule(draft.rules), rate: '1' })
    expect(sharedScope(draft)).toEqual(['Rule 4 covers the same partner and project as an earlier rule, so it is never used'])
  })
  it('gives a new rule an unused id', () => {
    const draft = draftOf(filled())
    expect(newRule(draft.rules).id).toBe('rule-4')
  })
})
