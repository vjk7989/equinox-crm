import { createElement as h } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount, type Host } from '../../auth/miniRender.testutil'

vi.mock('react', async original => (await import('../../auth/miniRender.testutil')).miniHooks(await original<typeof import('react')>()))
vi.mock('../../firebase', () => ({ auth: {}, db: {}, functions: {}, storage: {} }))

import { partnerSettings } from '../../../functions/src/partners/partnerSettingsLib'
import { sanitizeCommission } from '../../../functions/src/crm/commissionLib'
import type { SectionProps } from './section'
import { partnerErrors, PartnersSection } from './PartnersSection'
import { CommissionSection } from './CommissionSection'
import { draftErrors, draftOf, newRule, settingsOf } from './commissionForm'

type Stored = { partners: ReturnType<typeof partnerSettings>; commission: ReturnType<typeof sanitizeCommission>; lists: { channelPartners: { id: string; label: string; active: boolean }[]; projects: [] } }
let stored: Stored
const props = (): SectionProps => ({ settings: stored, notify: () => {}, roles: [], save: (change: (current: Stored) => Stored) => { stored = change(stored) } }) as unknown as SectionProps
const open = (section: typeof PartnersSection) => mount(() => h(section, props()))
type View = ReturnType<typeof open>
const inputs = (view: View, test: (host: Host) => boolean) => view.find(host => host.type === 'input' && test(host))
const type = (view: View, host: Host, value: string) => { (host.props.onChange as (event: unknown) => void)({ target: { value } }); view.refresh() }
const saveButton = (view: View) => view.find(host => host.type === 'button' && host.props.className === 'btn pri')[0]
const draft = (over: object = {}) => ({ ...partnerSettings(undefined), alertDays: '60, 30', protectionDays: '60', ...over })

beforeEach(() => { stored = { partners: partnerSettings(undefined), commission: sanitizeCommission(undefined), lists: { channelPartners: [{ id: 'old-cp', label: 'Old Partner', active: false }], projects: [] } } })

describe('partner settings', () => {
  it('accepts both ends of every limit and refuses one past them', () => {
    for (const good of [{ alertDays: '0, 365' }, { alertDays: '' }, { alertDays: Array(10).fill('1').join(',') }, { protectionDays: '0' }, { protectionDays: '3650' }]) expect(partnerErrors(draft(good))).toEqual([])
    for (const bad of [{ alertDays: '366' }, { alertDays: '-1' }, { alertDays: '1.5' }, { alertDays: Array(11).fill('1').join(',') }, { protectionDays: '3651' }, { protectionDays: '' }, { protectionDays: '-1' }]) expect(partnerErrors(draft(bad))).toHaveLength(1)
  })
  it('an admin can remove every document type, and it stays removed', () => {
    const view = open(PartnersSection)
    for (let left = 5; left > 0; left--) view.click(view.button('Remove'))
    view.click(saveButton(view))
    expect(stored.partners.kycDocs).toEqual([])
    expect(partnerSettings(stored.partners).kycDocs).toEqual([])
  })
  it('a document with no name cannot be saved', () => {
    const view = open(PartnersSection)
    view.click(view.button('Add document'))
    expect(saveButton(view).props.disabled).toBe(true)
  })
  it('a new document type never takes the id of a removed one, whose files would then count for it', () => {
    const add = (view: View, label: string) => { view.click(view.button('Add document')); type(view, inputs(view, host => host.props.maxLength === 60).slice(-1)[0]!, label); view.click(saveButton(view)) }
    const view = open(PartnersSection)
    add(view, 'Bank letter')
    const removed = stored.partners.kycDocs.slice(-1)[0]!.id
    view.click(view.find(host => host.type === 'button' && String(host.props.className).includes('ds-btn')).filter(host => JSON.stringify(host.children).includes('Remove')).slice(-1)[0])
    view.click(saveButton(view))
    expect(stored.partners.kycDocs.map(doc => doc.id)).not.toContain(removed)
    add(view, 'Trade licence')
    expect(stored.partners.kycDocs.slice(-1)[0]!.label).toBe('Trade licence')
    expect(stored.partners.kycDocs.slice(-1)[0]!.id).not.toBe(removed)
  })
  it('hiding portal phones is off until the admin switches it on', () => {
    const view = open(PartnersSection)
    const box = inputs(view, host => host.props.type === 'checkbox')[2]
    expect(box.props.checked).toBe(false);
    (box.props.onChange as (event: unknown) => void)({ target: { checked: true } })
    view.refresh()
    view.click(saveButton(view))
    expect(stored.partners.maskPortalPhones).toBe(true)
  })
})

describe('commission settings', () => {
  const rule = (over: object = {}) => ({ ...newRule([]), rate: '2', ...over })
  const errors = (over: object) => draftErrors({ ...draftOf(sanitizeCommission(undefined)), rules: [rule(over)] })
  it('rates stop at 100% and two decimals, for the ATS and ATB parts too', () => {
    for (const rate of ['0', '0.01', '100']) expect(errors({ rate, atsRate: rate, atbRate: rate })).toEqual([])
    for (const rate of ['100.01', '-1', '1.005', 'x']) expect(errors({ rate, atsRate: rate, atbRate: rate })).toHaveLength(3)
    expect(errors({ rate: '' })).toHaveLength(1)
    expect(errors({ atsRate: '', atbRate: '' })).toEqual([])
  })
  it('every rate from 0.01% to 100% and an odd-paise amount survive save and reopen', () => {
    const base = draftOf(sanitizeCommission(undefined))
    for (let bp = 1; bp <= 10_000; bp += 7) {
      const saved = settingsOf({ ...base, rules: [rule({ rate: String(bp / 100), atsRate: String(bp / 100) })] })
      expect(saved.rules[0]).toMatchObject({ rateBp: bp, atsRateBp: bp })
      expect(settingsOf(draftOf(saved))).toEqual(saved)
    }
    const flat = settingsOf({ ...base, rules: [rule({ kind: 'flat', flat: '1,00,000.05' })] })
    expect(flat.rules[0].flatPaise).toBe(10_000_005)
    expect(settingsOf(draftOf(flat))).toEqual(flat)
  })
  it('a rule for an archived partner keeps that partner', () => {
    stored.commission = settingsOf({ ...draftOf(sanitizeCommission(undefined)), rules: [rule({ partnerId: 'old-cp' })] })
    const view = open(CommissionSection)
    const select = view.find(host => host.type === 'select')[0]
    expect(select.props.value).toBe('old-cp')
    expect(select.children.some(option => typeof option !== 'string' && option.props.value === 'old-cp')).toBe(true)
  })
  it('no rules is allowed, and says commission is not being paid', () => {
    const view = open(CommissionSection)
    expect(view.text()).toContain('Add a rule to start paying commission')
    expect(saveButton(view).props.disabled).toBe(true)
  })
})
