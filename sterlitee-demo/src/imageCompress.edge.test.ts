import { afterEach, describe, expect, it, vi } from 'vitest'
import { compressImage } from './imageCompress'

const LIMIT = 500 * 1024
const fileOf = (type: string, size: number, name = 'photo', head: number[] = []) => {
  const bytes = new Uint8Array(size)
  bytes.set(head)
  return new File([bytes], name, { type, lastModified: 1234 })
}
const ascii = (text: string) => [...text].map(letter => letter.charCodeAt(0))

function stubCanvas(width: number, height: number, output: number | null, context: object | null = { drawImage: vi.fn() }) {
  const close = vi.fn()
  const canvas = {
    width: 0, height: 0,
    getContext: vi.fn(() => context),
    toBlob: (done: (blob: Blob | null) => void, type: string) => done(output === null ? null : new Blob([new Uint8Array(output)], { type })),
  }
  const decode = vi.fn(async () => ({ width, height, close }))
  vi.stubGlobal('createImageBitmap', decode)
  vi.stubGlobal('document', { createElement: () => canvas })
  return { canvas, decode, close, context }
}
afterEach(() => vi.unstubAllGlobals())

describe('compressImage limits', () => {
  it('starts one byte above 500 KB', async () => {
    const { decode } = stubCanvas(3000, 2000, 10)
    for (const size of [0, 1, LIMIT - 1, LIMIT]) { const file = fileOf('image/png', size); expect(await compressImage(file)).toBe(file) }
    expect(decode).not.toHaveBeenCalled()
    expect((await compressImage(fileOf('image/png', LIMIT + 1))).size).toBe(10)
  })
  it.each([[2000, 1000, 2000, 1000], [2001, 1000, 2000, 1000], [20000, 3, 2000, 1], [3, 20000, 1, 2000], [1, 1, 1, 1]])('%i x %i becomes %i x %i', async (width, height, outWidth, outHeight) => {
    const { canvas } = stubCanvas(width, height, 10)
    await compressImage(fileOf('image/jpeg', LIMIT + 1))
    expect([canvas.width, canvas.height]).toEqual([outWidth, outHeight])
  })
  it('an equal-sized result sends the original, one byte less sends the new file', async () => {
    const file = fileOf('image/jpeg', LIMIT + 1)
    stubCanvas(3000, 2000, file.size)
    expect(await compressImage(file)).toBe(file)
    stubCanvas(3000, 2000, file.size - 1)
    expect(await compressImage(file)).not.toBe(file)
  })
})

describe('compressImage on awkward files', () => {
  it('leaves HEIC, SVG, GIF, unknown and empty types alone', async () => {
    const { decode } = stubCanvas(3000, 2000, 10)
    for (const type of ['image/heic', 'image/heif', 'image/svg+xml', 'image/gif', 'video/mp4', '']) { const file = fileOf(type, LIMIT * 2, 'photo.jpg'); expect(await compressImage(file)).toBe(file) }
    expect(decode).not.toHaveBeenCalled()
  })
  it('a transparent PNG stays a PNG on a canvas that keeps alpha', async () => {
    const { canvas } = stubCanvas(3000, 2000, 10)
    expect((await compressImage(fileOf('image/png', LIMIT * 2))).type).toBe('image/png')
    expect(canvas.getContext).toHaveBeenCalledWith('2d')
  })
  it('sends the original when the canvas has no context or gives no blob (image too big for the phone)', async () => {
    const file = fileOf('image/jpeg', LIMIT * 2)
    stubCanvas(30000, 30000, 10, null)
    expect(await compressImage(file)).toBe(file)
    stubCanvas(30000, 30000, null)
    expect(await compressImage(file)).toBe(file)
  })
  it('sends the original on a browser without createImageBitmap', async () => {
    vi.stubGlobal('createImageBitmap', undefined)
    const file = fileOf('image/jpeg', LIMIT * 2)
    expect(await compressImage(file)).toBe(file)
  })
  it('keeps the exact name and date, and frees the decoded image', async () => {
    const { close } = stubCanvas(3000, 2000, 10)
    const sent = await compressImage(fileOf('image/webp', LIMIT * 2, 'नक्शा (1).final.WEBP'))
    expect([sent.name, sent.lastModified]).toEqual(['नक्शा (1).final.WEBP', 1234])
    expect(close).toHaveBeenCalledTimes(1)
  })
  // A canvas holds one frame, so re-encoding drops the rest of the animation.
  it('leaves an animated WebP alone', async () => {
    stubCanvas(3000, 2000, 10)
    const head = [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBPVP8X'), 10, 0, 0, 0, 0x02, 0, 0, 0, 0xb7, 0x0b, 0, 0xcf, 0x07, 0, ...ascii('ANIM')]
    const file = fileOf('image/webp', LIMIT * 2, 'walkthrough.webp', head)
    expect(await compressImage(file)).toBe(file)
  })
})
