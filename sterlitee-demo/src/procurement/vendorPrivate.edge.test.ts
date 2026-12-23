// R9: what the vendor dialog shows to someone who is not sent the PAN and bank details.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, functions: {}, storage: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: () => async () => ({ data: {} }) }))
vi.mock('firebase/storage', () => ({ ref: vi.fn(), uploadBytes: vi.fn(), getDownloadURL: vi.fn() }))
const { VendorDialog } = await import('./VendorsTab')

const vendor = { id: 'v1', name: 'Vendor One', gstin: '36AAAPL1234C1Z5', version: 2, archived: false, kycState: 'approved', files: [] }
const show = (extra: object, canBuy = false) => renderToStaticMarkup(createElement(VendorDialog, { vendor: { ...vendor, ...extra }, data: { rows: [], kycDocs: [], required: false, canBuy }, onClose: () => {}, onChanged: () => {} } as any))

describe('the vendor dialog', () => {
  it('without them shows the GSTIN and leaves PAN and bank out altogether', () => {
    const html = show({})
    expect(html).toContain('GSTIN 36AAAPL1234C1Z5')
    expect(html).not.toMatch(/PAN |Bank account|undefined|Account holder|Save bank/)
  })
  it('with them but none stored says so', () => {
    const html = show({ pan: '', bank: null })
    expect(html).toContain('PAN not given')
    expect(html).toContain('Not given.')
  })
  it('with them stored shows the masked account, and fields only to a buyer', () => {
    const extra = { pan: 'AAAPL1234C', bank: { holder: 'Holder', bankName: 'Bank', account: '••••1234', ifsc: 'QUIE0123456' } }
    expect(show(extra)).toContain('account ••••1234')
    expect(show(extra)).not.toContain('Save bank details')
    expect(show(extra, true)).toContain('Save bank details')
  })
})
