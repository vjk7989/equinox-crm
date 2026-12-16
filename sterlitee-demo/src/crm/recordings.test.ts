import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Handlers = { next: (snapshot: { bytesTransferred: number; totalBytes: number }) => void; error: (error: { code?: string }) => void; complete: () => void }

const storage = vi.hoisted(() => ({
  handlers: null as null | Handlers,
  task: { cancel: vi.fn(), snapshot: { ref: { path: 'uploaded' } }, on: vi.fn() },
  ref: vi.fn((_storage: unknown, path: string) => ({ path })),
  uploadBytesResumable: vi.fn(),
  getDownloadURL: vi.fn(),
}))
vi.mock('firebase/storage', () => ({ ref: storage.ref, uploadBytesResumable: storage.uploadBytesResumable, getDownloadURL: storage.getDownloadURL }))
vi.mock('../firebase', () => ({ storage: { name: 'storage' } }))

const { MAX_RECORDING_BYTES, audioTypeOf, recordingPath, sanitizeFileName, uploadRecording, validateRecordingFile } = await import('./recordings')

const file = (name: string, type: string, size = 1024) => ({ name, type, size }) as unknown as File

beforeEach(() => {
  vi.clearAllMocks()
  storage.handlers = null
  storage.task.on.mockImplementation((_event: string, next: Handlers['next'], error: Handlers['error'], complete: Handlers['complete']) => {
    storage.handlers = { next, error, complete }
  })
  storage.uploadBytesResumable.mockReturnValue(storage.task)
  storage.getDownloadURL.mockResolvedValue('https://example.test/file.mp3')
})

afterEach(() => vi.useRealTimers())

describe('recordingPath (A9)', () => {
  it('is call-recordings/{leadId}/{timestamp}-{file}', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_765_000_000_000)
    expect(recordingPath('L-1', 'call.mp3')).toBe('call-recordings/L-1/1765000000000-call.mp3')
  })

  it('cannot escape the lead folder via slashes or dot segments', () => {
    const path = recordingPath('../other/lead', '../../evil.mp3')
    const [, leadId, fileName] = path.split('/')
    expect(path.split('/')).toHaveLength(3)
    expect(leadId).not.toContain('..')
    expect(fileName).toMatch(/^\d+-evil\.mp3$/)
  })

  it('sanitizes spaces and falls back to "recording" for an empty name', () => {
    expect(sanitizeFileName('my call 1.m4a')).toBe('my-call-1.m4a')
    expect(sanitizeFileName('')).toBe('recording')
    expect(sanitizeFileName('///')).toBe('recording')
  })

  it('keeps at most the last 80 characters', () => {
    expect(sanitizeFileName('a'.repeat(100) + '.mp3')).toHaveLength(80)
    expect(sanitizeFileName('a'.repeat(100) + '.mp3').endsWith('.mp3')).toBe(true)
  })
})

describe('client-side validation before upload (A9)', () => {
  it('accepts an audio file up to exactly 20 MB', () => {
    expect(MAX_RECORDING_BYTES).toBe(20 * 1024 * 1024)
    expect(validateRecordingFile(file('a.mp3', 'audio/mpeg', 1))).toBe('')
    expect(validateRecordingFile(file('a.mp3', 'audio/mpeg', MAX_RECORDING_BYTES))).toBe('')
  })

  it('rejects one byte over 20 MB', () => {
    expect(validateRecordingFile(file('a.mp3', 'audio/mpeg', MAX_RECORDING_BYTES + 1))).toBe('File is larger than 20 MB.')
  })

  it('rejects an empty file', () => {
    expect(validateRecordingFile(file('a.mp3', 'audio/mpeg', 0))).toBe('File is empty.')
  })

  it.each([['clip.mp4', 'video/mp4'], ['doc.pdf', 'application/pdf'], ['x.mp3', 'text/plain'], ['tool.exe', ''], ['noext', 'application/octet-stream']])('rejects non-audio %s (%s)', (name, type) => {
    expect(validateRecordingFile(file(name, type))).toMatch(/^Unsupported file type/)
  })

  it.each([
    ['a.mp3', 'AUDIO/MPEG', 'audio/mpeg'],
    ['a.webm', 'audio/webm;codecs=opus', 'audio/webm'],
    ['a.m4a', '', 'audio/x-m4a'],
    ['A.WAV', 'application/octet-stream', 'audio/wav'],
  ])('derives the audio type of %s (%s)', (name, type, expected) => {
    expect(audioTypeOf(file(name, type))).toBe(expected)
  })
})

// The recorder UI needs a DOM; these cover the File it builds from a clip plus the call order in source.
describe('recorded clips are validated (A9)', () => {
  const clipFile = (bytes: number, type: string, extension: string) => new File([new Uint8Array(bytes)], `recording-20261216.${extension}`, { type })

  it.each([['audio/webm', 'webm'], ['audio/mp4', 'm4a']])('accepts a %s clip', (type, extension) => {
    expect(validateRecordingFile(clipFile(10, type, extension))).toBe('')
  })

  it('rejects a recorded clip over 20 MB and an empty clip', () => {
    expect(validateRecordingFile(clipFile(MAX_RECORDING_BYTES + 1, 'audio/webm', 'webm'))).toBe('File is larger than 20 MB.')
    expect(validateRecordingFile(clipFile(0, 'audio/webm', 'webm'))).toBe('File is empty.')
  })

  it('RecordWorkspace validates the clip before submitting it', () => {
    const source = readFileSync(fileURLToPath(new URL('./RecordWorkspace.tsx', import.meta.url)), 'utf8')
    const body = source.slice(source.indexOf('const uploadClip'))
    const validated = body.indexOf('validateRecordingFile(')
    expect(validated).toBeGreaterThan(-1)
    expect(validated).toBeLessThan(body.indexOf('submit('))
  })
})

describe('uploadRecording (A9)', () => {
  it('uploads to the given path with the content type and resolves the download url', async () => {
    const progress = vi.fn()
    const pending = uploadRecording('call-recordings/L1/1-a.mp3', new Blob(['x']), 'audio/mpeg', progress)
    expect(storage.ref).toHaveBeenCalledWith({ name: 'storage' }, 'call-recordings/L1/1-a.mp3')
    expect(storage.uploadBytesResumable.mock.calls[0][2]).toEqual({ contentType: 'audio/mpeg' })
    storage.handlers?.next({ bytesTransferred: 1, totalBytes: 3 })
    storage.handlers?.complete()
    expect(await pending).toEqual({ ok: true, path: 'call-recordings/L1/1-a.mp3', url: 'https://example.test/file.mp3' })
    expect(progress).toHaveBeenCalledWith(33)
  })

  it('maps storage/unauthorized to the not-permitted message', async () => {
    const pending = uploadRecording('p', new Blob(['x']), 'audio/mpeg', () => undefined)
    storage.handlers?.error({ code: 'storage/unauthorized' })
    expect(await pending).toEqual({ ok: false, error: 'Not permitted to upload recordings' })
  })

  it('maps other storage errors to Upload failed', async () => {
    const pending = uploadRecording('p', new Blob(['x']), 'audio/mpeg', () => undefined)
    storage.handlers?.error({ code: 'storage/quota-exceeded' })
    expect(await pending).toEqual({ ok: false, error: 'Upload failed' })
  })

  it('fails when the download url cannot be read', async () => {
    storage.getDownloadURL.mockRejectedValue(new Error('nope'))
    const pending = uploadRecording('p', new Blob(['x']), 'audio/mpeg', () => undefined)
    storage.handlers?.complete()
    expect(await pending).toEqual({ ok: false, error: 'Upload failed' })
  })

  it('fails when starting the upload throws', async () => {
    storage.uploadBytesResumable.mockImplementation(() => { throw new Error('bad') })
    expect(await uploadRecording('p', new Blob(['x']), 'audio/mpeg', () => undefined)).toEqual({ ok: false, error: 'Upload failed' })
  })

  it('cancels and times out after 120 s', async () => {
    vi.useFakeTimers()
    const pending = uploadRecording('p', new Blob(['x']), 'audio/mpeg', () => undefined)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(await pending).toEqual({ ok: false, error: 'Upload timed out' })
    expect(storage.task.cancel).toHaveBeenCalledTimes(1)
  })
})
