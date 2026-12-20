import { describe, expect, it } from 'vitest'
import { kycWarning, missingKyc, requiredDocs, validateWaiver } from './kycLib'

const docs = [
  { id: 'pan', label: 'PAN', mandatory: true },
  { id: 'gst', label: 'GST', mandatory: true, buyerTypes: ['company'] },
  { id: 'photo', label: 'Photo', mandatory: false },
]
describe('kycLib', () => {
  it('requiredDocs filters by buyer type and mandatory', () => {
    expect(requiredDocs('individual', docs).map(d => d.id)).toEqual(['pan'])
    expect(requiredDocs('company', docs).map(d => d.id)).toEqual(['pan', 'gst'])
    expect(requiredDocs(undefined, docs).map(d => d.id)).toEqual(['pan'])
  })
  it('missingKyc skips verified and validly waived, checks co-applicants', () => {
    const c = {
      applicants: [{ name: 'A', buyerType: 'individual' }, { name: 'B', buyerType: 'company' }],
      kyc: { '0': { pan: { status: 'verified' } }, '1': { pan: { status: 'waived', reason: 'later' }, gst: { status: 'uploaded' } } },
    }
    expect(missingKyc(c, docs).map(m => `${m.applicant}:${m.docId}`)).toEqual(['1:gst'])
  })
  it('waiver without reason or over 300 chars does not count', () => {
    const c = { applicants: [{ buyerType: 'individual' }], kyc: { '0': { pan: { status: 'waived' } } } }
    expect(missingKyc(c, docs)).toHaveLength(1)
    expect(missingKyc({ ...c, kyc: { '0': { pan: { status: 'waived', reason: 'x'.repeat(301) } } } }, docs)).toHaveLength(1)
    expect(missingKyc({ ...c, kyc: { '0': { pan: { status: 'waived', reason: 'x'.repeat(300) } } } }, docs)).toHaveLength(0)
    expect(validateWaiver('  ')).toMatchObject({ ok: false })
    expect(validateWaiver('x'.repeat(301))).toMatchObject({ ok: false })
    expect(validateWaiver(' ok ')).toEqual({ ok: true, reason: 'ok' })
  })
  it('kycWarning is informational', () => {
    expect(kycWarning({ applicants: [{ buyerType: 'individual' }] }, { kycDocs: docs })).toMatchObject({ missing: [{ docId: 'pan' }], message: expect.stringContaining('KYC incomplete') })
    expect(kycWarning(null, { kycDocs: docs })).toEqual({ missing: [], message: '' })
  })
})
