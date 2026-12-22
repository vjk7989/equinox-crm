import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  partners: { rows: [] as unknown[], loading: false, failed: false, retry: vi.fn() }, settings: true, call: vi.fn(), upload: vi.fn(), compress: vi.fn(),
}))
vi.mock('../firebase', () => ({ db: {}, functions: {}, storage: {}, auth: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => api.call(name, data) }))
vi.mock('firebase/storage', () => ({ ref: (_storage: unknown, path: string) => path, uploadBytes: api.upload, getDownloadURL: vi.fn() }))
vi.mock('../imageCompress', () => ({ compressImage: api.compress }))
vi.mock('../crm/receivablesClient', () => ({ useCollection: () => api.partners }))
vi.mock('./partnersClient', async original => {
  const real = await original<typeof import('./partnersClient')>()
  const { partnerSettings } = await import('../../functions/src/partners/partnerSettingsLib')
  return { ...real, usePartnerSettings: () => ({ settings: api.settings ? partnerSettings(undefined) : null, failed: false, retry: vi.fn() }) }
})

const { PartnersPage, filterPartners } = await import('./PartnersPage')
const { expiryState, savePartner, uploadPartnerFile, versionsOf, worstExpiry } = await import('./partnersClient')

const partner = (over: Record<string, unknown> = {}): any => ({ id: 'p1', kind: 'cp', name: 'Asha Homes', pan: 'ABCDE1234F', status: 'active', archived: false, reraExpiry: '', kyc: [], agreements: [], ...over })
const file = (over: Record<string, unknown> = {}): any => ({ docType: 'pan', name: 'PAN', path: 'partners/p1/a', expiresOn: '', addedBy: 'a@x.com', at: '2026-01-01', ...over })
const page = (roleId = 'admin') => renderToStaticMarkup(createElement(PartnersPage, { roleId, leads: [], notify: () => {} }))
const META = { kind: 'kyc' as const, docType: 'pan', name: 'PAN', expiresOn: '' }

beforeEach(() => {
  Object.assign(api.partners, { rows: [partner()], loading: false, failed: false })
  api.settings = true
  api.call.mockReset().mockResolvedValue({ data: { id: 'p1' } })
  api.upload.mockReset().mockResolvedValue({})
  api.compress.mockReset().mockImplementation(async (given: File) => given)
})

describe('partners page states', () => {
  it('lists partners with status, and offers Add', () => {
    const html = page()
    expect(html).toContain('Asha Homes')
    expect(html).toContain('Active')
    expect(html).toContain('Add partner')
  })
  it('shows no permission to a role without the commission permission, and no partner', () => {
    const html = page('executive')
    expect(html).toContain('permission to see partners')
    expect(html).not.toContain('Asha Homes')
  })
  it('loading, error with Retry, and empty', () => {
    api.partners.loading = true
    expect(page()).not.toContain('No partners')
    Object.assign(api.partners, { loading: false, failed: true })
    expect(page()).toContain('Retry')
    Object.assign(api.partners, { failed: false, rows: [] })
    expect(page()).toContain('No partners registered yet.')
  })
})

describe('list, expiry and versions', () => {
  it('filters by kind, archive and text', () => {
    const all = [partner(), partner({ id: 'p2', kind: 'agency', name: 'Bright', pan: '' }), partner({ id: 'p3', name: 'Old', archived: true })]
    expect(filterPartners(all, '', 'all', false).map(item => item.id)).toEqual(['p1', 'p2'])
    expect(filterPartners(all, '', 'agency', false).map(item => item.id)).toEqual(['p2'])
    expect(filterPartners(all, 'abcde', 'all', false).map(item => item.id)).toEqual(['p1'])
    expect(filterPartners(all, '', 'all', true).map(item => item.id)).toEqual(['p3'])
  })
  it('warns inside the alert days and after the date', () => {
    expect(expiryState('2026-12-01', [60, 7], '2026-12-22')?.tone).toBe('bad')
    expect(expiryState('2027-02-20', [60, 7], '2026-12-22')?.tone).toBe('warn')
    expect(expiryState('2027-02-21', [60, 7], '2026-12-22')?.tone).toBe('good')
    expect(expiryState('', [60], '2026-12-22')).toBeNull()
  })
  it('judges only the latest version of a document', () => {
    const kyc = [file({ expiresOn: '2020-01-01' }), file({ path: 'partners/p1/b', expiresOn: '2030-01-01' })]
    expect(versionsOf(kyc, 'pan').map(item => item.path)).toEqual(['partners/p1/b', 'partners/p1/a'])
    expect(worstExpiry(partner({ kyc }), [60], '2026-12-22')?.tone).toBe('good')
  })
})

describe('uploads and calls', () => {
  it('sends a PDF as it is, to a new path in the partner folder, then records it', async () => {
    const pdf = new File(['x'], 'my pan.pdf', { type: 'application/pdf' })
    expect((await uploadPartnerFile('p1', META, pdf)).ok).toBe(true)
    expect(api.compress).not.toHaveBeenCalled()
    const path = api.upload.mock.calls[0][0]
    expect(path).toMatch(/^partners\/p1\/kyc-\d+-my_pan\.pdf$/)
    expect(api.call).toHaveBeenCalledWith('partnerFileAdd', { id: 'p1', ...META, path })
  })
  it('compresses a photo, and refuses other types without uploading', async () => {
    await uploadPartnerFile('p1', META, new File(['x'], 'a.jpg', { type: 'image/jpeg' }))
    expect(api.compress).toHaveBeenCalledTimes(1)
    api.upload.mockClear()
    expect((await uploadPartnerFile('p1', META, new File(['x'], 'a.exe', { type: 'application/x-msdownload' }))).ok).toBe(false)
    expect(api.upload).not.toHaveBeenCalled()
  })
  it('records nothing when the upload fails', async () => {
    api.upload.mockRejectedValue(new Error('offline'))
    expect((await uploadPartnerFile('p1', META, new File(['x'], 'a.pdf', { type: 'application/pdf' }))).ok).toBe(false)
    expect(api.call).not.toHaveBeenCalled()
  })
  it('shows the server message for a duplicate, and its own for an undeployed function', async () => {
    api.call.mockRejectedValue({ code: 'functions/already-exists', message: 'A partner with this PAN already exists' })
    expect(await savePartner(partner())).toEqual({ ok: false, error: 'A partner with this PAN already exists' })
    api.call.mockRejectedValue({ code: 'functions/not-found', message: 'not-found' })
    expect(await savePartner(partner())).toEqual({ ok: false, error: "Couldn't reach the server. Try again." })
  })
})
