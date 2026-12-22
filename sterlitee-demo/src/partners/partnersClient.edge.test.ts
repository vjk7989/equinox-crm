import { beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ call: vi.fn(), upload: vi.fn() }))
vi.mock('../firebase', () => ({ auth: {}, db: {}, functions: {}, storage: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_: unknown, name: string) => (data: unknown) => api.call(name, data) }))
vi.mock('firebase/storage', () => ({ ref: (_: unknown, path: string) => path, uploadBytes: api.upload, getDownloadURL: vi.fn() }))

const { expiryState, MAX_FILE_BYTES, partnerRecords, todayIst, uploadPartnerFile, worstExpiry } = await import('./partnersClient')
const META = { kind: 'kyc' as const, docType: 'pan', name: 'PAN', expiresOn: '' }
const pdf = (bytes: number, name = 'a.pdf') => new File([new Uint8Array(bytes)], name, { type: 'application/pdf' })

beforeEach(() => { api.call.mockReset().mockResolvedValue({ data: {} }); api.upload.mockReset().mockResolvedValue({}) })

describe('expiry days', () => {
  it('today is the India day on both sides of midnight and of a year end', () => {
    expect(todayIst(new Date('2026-12-31T18:29:59Z'))).toBe('2026-12-31')
    expect(todayIst(new Date('2026-12-31T18:30:00Z'))).toBe('2027-01-01')
  })
  it('the expiry day itself is still valid, the day after is not', () => {
    expect(expiryState('2026-12-31', [], '2026-12-31')).toEqual({ tone: 'warn', label: 'Valid till 2026-12-31' })
    expect(expiryState('2026-12-31', [], '2027-01-01')).toEqual({ tone: 'bad', label: 'Expired 2026-12-31' })
    expect(expiryState('2027-01-01', [], '2026-12-31')?.tone).toBe('good')
  })
  it('a leap day counts, and an unreadable date is no date', () => {
    expect(expiryState('2028-03-01', [2], '2028-02-28')?.tone).toBe('warn')
    expect(expiryState('2028-03-01', [1], '2028-02-28')?.tone).toBe('good')
    expect(expiryState('soon', [60], '2026-12-31')).toBeNull()
  })
  it('a partner with no files or dates has no badge', () => {
    expect(worstExpiry({ reraExpiry: '' } as never, [60], '2026-12-31')).toBeNull()
  })
})

describe('uploads', () => {
  it('10 MB is accepted, one byte more or an empty file is not', async () => {
    expect((await uploadPartnerFile('p1', META, pdf(MAX_FILE_BYTES))).ok).toBe(true)
    expect((await uploadPartnerFile('p1', META, pdf(MAX_FILE_BYTES + 1))).ok).toBe(false)
    expect((await uploadPartnerFile('p1', META, pdf(0))).ok).toBe(false)
    expect(api.upload).toHaveBeenCalledTimes(1)
  })
  it('a file name cannot leave the partner folder', async () => {
    for (const name of ['..\\..\\p2\\pan.pdf', '../p2/pan.pdf', 'C:\\Users\\x\\pan.pdf', 'पैन कार्ड.pdf']) {
      await uploadPartnerFile('p1', META, pdf(1, name))
      expect(api.upload.mock.lastCall![0]).toMatch(/^partners\/p1\/kyc-\d+-[\w.-]+$/)
    }
  })
})

describe('refusals', () => {
  it('never shows an internal message, and survives an error with no code', async () => {
    for (const error of [{ code: 'functions/internal', message: 'stack trace' }, new Error('socket hang up'), {}]) {
      api.call.mockRejectedValueOnce(error)
      expect(await partnerRecords('p1')).toEqual({ ok: false, error: "Couldn't reach the server. Try again." })
    }
    api.call.mockRejectedValueOnce({ code: 'functions/permission-denied', message: 'x' })
    expect(await partnerRecords('p1')).toEqual({ ok: false, error: 'Not permitted' })
  })
})
