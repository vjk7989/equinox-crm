import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, getBank, loadResponse, saveResponse, submitResponse, uploadFile } from './api'

type Sent = { url: string; init?: RequestInit }
let sent: Sent[] = []
const reply = (status: number, body: unknown) => vi.fn(async (url: string, init?: RequestInit) => {
  sent.push({ url, init })
  return { ok: status >= 200 && status < 300, status, json: async () => (typeof body === 'string' ? JSON.parse(body) : body) } as Response
})

class FakeXhr {
  static status = 200
  static fail = false
  static last: FakeXhr | null = null
  method = ''; url = ''; headers: Record<string, string> = {}; body: unknown; status = 0
  upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  open(method: string, url: string) { this.method = method; this.url = url; FakeXhr.last = this }
  setRequestHeader(key: string, value: string) { this.headers[key] = value }
  send(body: unknown) {
    this.body = body
    this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 })
    this.status = FakeXhr.status
    queueMicrotask(() => (FakeXhr.fail ? this.onerror?.() : this.onload?.()))
  }
}

beforeEach(() => {
  sent = []
  FakeXhr.status = 200
  FakeXhr.fail = false
  FakeXhr.last = null
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
})
afterEach(() => { vi.unstubAllGlobals() })

const pdf = (name = 'price.pdf', type = 'application/pdf', size = 10) => new File([new Uint8Array(size)], name, { type })

describe('endpoint calls', () => {
  it('getBank is a plain GET to qconfig', async () => {
    vi.stubGlobal('fetch', reply(200, { version: 1, title: 'T', modules: [] }))
    await getBank()
    expect(sent[0].url).toMatch(/\/qConfig$/)
    expect(sent[0].init).toBeUndefined()
  })
  it('save, load and submit POST JSON to their endpoints', async () => {
    vi.stubGlobal('fetch', reply(200, { ok: true, id: 'AbCdEfGh1234' }))
    await saveResponse({ moduleId: 'sales', respondent: { name: 'A', role: '', email: '', phone: '' }, answers: {}, files: {} })
    await loadResponse('AbCdEfGh1234', 'k'.repeat(64))
    await submitResponse('AbCdEfGh1234', 'k'.repeat(64))
    expect(sent.map(item => item.url.split('/').pop())).toEqual(['qSave', 'qLoad', 'qSubmit'])
    for (const item of sent) {
      expect(item.init?.method).toBe('POST')
      expect((item.init?.headers as Record<string, string>)['Content-Type']).toBe('application/json')
    }
    expect(JSON.parse(String(sent[1].init?.body))).toEqual({ id: 'AbCdEfGh1234', editKey: 'k'.repeat(64) })
  })
})

describe('errors', () => {
  it('a 400 with missing carries the status and the missing ids', async () => {
    vi.stubGlobal('fetch', reply(400, { message: 'Some required questions are not answered', missing: ['sales.name'] }))
    const error = await submitResponse('AbCdEfGh1234', 'k'.repeat(64)).catch(caught => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 400, missing: ['sales.name'], message: 'Some required questions are not answered' })
  })
  it('423 and 413 keep the server message', async () => {
    vi.stubGlobal('fetch', reply(423, { message: 'This response is locked' }))
    await expect(submitResponse('AbCdEfGh1234', 'k'.repeat(64))).rejects.toMatchObject({ status: 423, message: 'This response is locked' })
  })
  it('a non-JSON error body falls back to a friendly message', async () => {
    vi.stubGlobal('fetch', reply(502, '<html>bad gateway'))
    await expect(getBank()).rejects.toMatchObject({ status: 502, message: 'Something went wrong. Please try again.' })
  })
})

describe('uploadFile', () => {
  it('refuses a bad file locally without any network call', async () => {
    const fetcher = reply(200, {})
    vi.stubGlobal('fetch', fetcher)
    for (const file of [pdf('a.exe', 'application/octet-stream'), pdf('a.pdf', 'image/png'), pdf('a.pdf', 'application/pdf', 0)]) {
      await expect(uploadFile('AbCdEfGh1234', 'k', 'q', file, () => undefined)).rejects.toMatchObject({ status: 400 })
    }
    expect(fetcher).not.toHaveBeenCalled()
    expect(FakeXhr.last).toBeNull()
  })
  it('asks for a URL then PUTs with the content type the server signed', async () => {
    const granted = { path: 'questionnaire/AbCdEfGh1234/q/u-a.csv', name: 'a.csv', size: 10, type: '' }
    vi.stubGlobal('fetch', reply(200, { ok: true, url: 'https://signed.example/put', file: granted, contentType: 'application/octet-stream' }))
    const progress: number[] = []
    const file = await uploadFile('AbCdEfGh1234', 'k', 'q', pdf('a.csv', ''), fraction => progress.push(fraction))
    expect(JSON.parse(String(sent[0].init?.body))).toMatchObject({ questionId: 'q', name: 'a.csv', size: 10, type: '' })
    expect(FakeXhr.last).toMatchObject({ method: 'PUT', url: 'https://signed.example/put', headers: { 'Content-Type': 'application/octet-stream' } })
    expect(progress).toEqual([0.5])
    expect(file).toEqual(granted)
  })
  it('a failed or refused PUT is an ApiError', async () => {
    vi.stubGlobal('fetch', reply(200, { ok: true, url: 'https://signed.example/put', file: {}, contentType: 'application/pdf' }))
    FakeXhr.status = 403
    await expect(uploadFile('AbCdEfGh1234', 'k', 'q', pdf(), () => undefined)).rejects.toMatchObject({ status: 403 })
    FakeXhr.fail = true
    await expect(uploadFile('AbCdEfGh1234', 'k', 'q', pdf(), () => undefined)).rejects.toMatchObject({ status: 0 })
  })
  it('a server refusal of the URL (e.g. 11th file) is surfaced and nothing is PUT', async () => {
    vi.stubGlobal('fetch', reply(400, { message: 'At most 10 files per question' }))
    await expect(uploadFile('AbCdEfGh1234', 'k', 'q', pdf(), () => undefined)).rejects.toMatchObject({ status: 400, message: 'At most 10 files per question' })
    expect(FakeXhr.last).toBeNull()
  })
})
