import { describe, expect, it } from 'vitest'
import { DEFAULT_PARTNERS, partnerSettings } from './partnerSettingsLib'
import { dateOf, expiryAlerts, parsePartner } from './partnersLib'

const PAN = 'ABCDE1234F'
const parse = (data: object) => parsePartner({ kind: 'cp', name: 'A', ...data })

describe('settings junk falls back to the defaults', () => {
  it.each([null, 'x', 7, [], true])('%j gives every default', raw => {
    expect(partnerSettings(raw)).toEqual(DEFAULT_PARTNERS)
  })
  it.each([1, 0, 'false', null])('approvalRequired %j never switches approval off', approvalRequired => {
    expect(partnerSettings({ approvalRequired }).approvalRequired).toBe(true)
  })
  it('keeps the day limits 0 and 365, drops -1, 366, fractions and text, and caps at ten', () => {
    expect(partnerSettings({ alertDays: [0, 365, -1, 366, 1.5, '30', NaN, null] }).alertDays).toEqual([365, 0])
    expect(partnerSettings({ alertDays: Array.from({ length: 40 }, (_, day) => day) }).alertDays).toHaveLength(10)
  })
  it('an alert list holding only junk gives the default days, not silence', () => {
    expect(partnerSettings({ alertDays: ['60', '30', -7] }).alertDays).toEqual(DEFAULT_PARTNERS.alertDays)
  })
  it('a document list holding only junk gives the default documents', () => {
    expect(partnerSettings({ kycDocs: [1, null, { id: 'bad id', label: 'X' }, { id: 'pan' }] }).kycDocs).toEqual(DEFAULT_PARTNERS.kycDocs)
  })
  it('drops bad and repeated documents and never hands out the shared defaults', () => {
    expect(partnerSettings({ kycDocs: [{ id: 'a', label: ' A ', mandatory: 'yes' }, { id: 'a', label: 'B' }, null] }).kycDocs).toEqual([{ id: 'a', label: 'A', mandatory: false }])
    partnerSettings(undefined).kycDocs.pop()
    partnerSettings(undefined).alertDays.pop()
    expect(partnerSettings(undefined).kycDocs).toHaveLength(5)
    expect(partnerSettings(undefined).alertDays).toEqual([60, 30, 7])
  })
})

describe('partner input limits', () => {
  it('takes a 120 character name and refuses 121', () => {
    expect(parse({ name: 'x'.repeat(120) }).name).toHaveLength(120)
    expect(() => parse({ name: 'x'.repeat(121) })).toThrow('Name')
  })
  it.each([null, undefined, 'x', 7, []])('refuses the whole input %j cleanly', raw => {
    expect(() => parsePartner(raw)).toThrow('Kind')
  })
  it('refuses a PAN or GSTIN of the wrong shape or type', () => {
    for (const bad of [{ pan: 'ABCDE1234' }, { pan: 'ABCDE12345' }, { pan: 12345 }, { pan: [PAN] }, { gstin: `29${PAN}1Z` }, { gstin: `29${PAN}1Y5` }]) expect(() => parse(bad)).toThrow()
  })
  it('knows real days: leap day only in a leap year', () => {
    expect(dateOf('2028-02-29', 'D')).toBe('2028-02-29')
    expect(() => dateOf('2027-02-29', 'D')).toThrow('must be a date')
    expect(() => dateOf('01-02-2027', 'D')).toThrow('must be a date')
  })
  it.each(['2027-13-01', '2027-00-10', '2027-01-32'])('%s is an invalid argument, not a server error', date => {
    expect(() => dateOf(date, 'RERA expiry')).toThrow('RERA expiry must be a date')
  })
})

describe('expiry thresholds', () => {
  const today = '2027-01-01'
  const threshold = (expiresOn: string, days = [60, 30, 7]) => expiryAlerts('p', { name: 'A', reraExpiry: expiresOn }, days, today)[0]?.id.split('-').at(-1)
  it.each([['2027-03-03', undefined], ['2027-03-02', '60'], ['2027-02-01', '60'], ['2027-01-31', '30'], ['2027-01-09', '30'], ['2027-01-08', '7'], ['2027-01-01', '7'], ['2026-12-31', 'expired']])('%s gives %s', (date, wanted) => {
    expect(threshold(date)).toBe(wanted)
  })
  it('with no alert days it still tells once after expiry', () => {
    expect(threshold('2027-01-02', [])).toBeUndefined()
    expect(threshold('2026-12-31', [])).toBe('expired')
  })
  it('a partner with nothing filled in gives no alert and no error', () => {
    for (const row of [{}, { reraExpiry: 'soon' }, { reraExpiry: null, kyc: null, agreements: null }]) expect(expiryAlerts('p', row, [60], today)).toEqual([])
  })
  it('each document alerts on its own, and a renewal silences the old one', () => {
    const kyc = [{ docType: 'pan', name: 'P', expiresOn: '2027-01-05' }, { docType: 'gst', name: 'G', expiresOn: '2027-01-05' }, { docType: 'gst', name: 'G', expiresOn: '2029-01-05' }]
    expect(expiryAlerts('p', { kyc }, [60, 30, 7], today).map(alert => alert.id)).toEqual(['partner-expiry-p-kyc-pan-2027-01-05-7'])
  })
})
