import { describe, expect, it } from 'vitest'
import { freshDefaultLists, sanitizeLists, selectableLists } from './listsLib'

describe('phase 4 lists', () => {
  it('ships built-ins with flags and appears in the lists editor', () => {
    const lists = sanitizeLists(undefined)
    expect(lists.kycDocs.find(d => d.id === 'PAN')).toMatchObject({ mandatory: true, buyerTypes: [], system: true })
    expect(lists.kycDocs.find(d => d.id === 'Passport')?.buyerTypes).toEqual(['NRI'])
    expect(lists.chargeTypes.find(c => c.id === 'Registration')?.taxable).toBe(false)
    expect(lists.serviceCategories[0]).toMatchObject({ slaHours: 48, kind: 'complaint' })
    expect(lists.serviceStatuses.filter(s => s.closed).map(s => s.id)).toEqual(['Resolved', 'Closed'])
    expect(lists.warranties[0].months).toBe(60)
    const ids = selectableLists(lists).map(l => l.id)
    for (const id of ['buyerTypes', 'kycDocs', 'chargeTypes', 'loanSteps', 'registrationSteps', 'handoverItems', 'warranties', 'serviceCategories', 'serviceStatuses', 'entityKinds', 'projectTypes']) expect(ids).toContain(id)
  })
  it('built-ins cannot be deleted, flags are editable, junk is clamped', () => {
    const d = freshDefaultLists()
    const stored = { kycDocs: [{ id: 'PAN', label: 'PAN', active: true, mandatory: false, buyerTypes: ['NRI', 5] }, { id: 'c-abcd1', label: 'Visa', mandatory: true }], warranties: [{ id: 'Structure', label: 'Structure', months: 99999 }], serviceCategories: [{ id: 'Plumbing', label: 'Plumbing', slaHours: 'x', kind: 'bad' }] }
    const lists = sanitizeLists(stored)
    expect(lists.kycDocs.map(k => k.id)).toEqual(expect.arrayContaining(d.kycDocs.map(k => k.id)))
    expect(lists.kycDocs.find(k => k.id === 'PAN')).toMatchObject({ mandatory: false, buyerTypes: ['NRI'] })
    expect(lists.kycDocs.find(k => k.id === 'c-abcd1')).toMatchObject({ mandatory: true, buyerTypes: [] })
    expect(lists.warranties.find(w => w.id === 'Structure')?.months).toBe(600)
    expect(lists.serviceCategories.find(c => c.id === 'Plumbing')).toMatchObject({ slaHours: 48, kind: 'complaint' })
  })
  it('has the TDS (26QB) payment mode as a built-in that stays when the stored list drops it', () => {
    expect(sanitizeLists(undefined).paymentModes.map(m => m.id)).toContain('TDS (26QB)')
    const lists = sanitizeLists({ paymentModes: [{ id: 'Cash', label: 'Cash' }] })
    expect(lists.paymentModes.find(m => m.id === 'TDS (26QB)')).toMatchObject({ system: true, active: true })
  })
})
