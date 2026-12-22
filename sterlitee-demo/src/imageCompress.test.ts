import { afterEach, describe, expect, it, vi } from 'vitest'
import { compressImage } from './imageCompress'

const MB = 1024 * 1024
const fileOf = (type: string, size: number, name = 'photo.jpg') => new File([new Uint8Array(size)], name, { type })

// A stand-in browser: records the canvas size and hands back a blob of the chosen size and type.
function stubCanvas(width: number, height: number, outBytes: number, outType?: string) {
  const canvas = {
    width: 0, height: 0, quality: 0,
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob(done: (blob: Blob) => void, type: string, quality: number) {
      canvas.quality = quality
      done(new Blob([new Uint8Array(outBytes)], { type: outType ?? type }))
    },
  }
  const decode = vi.fn(async () => ({ width, height, close: vi.fn() }))
  vi.stubGlobal('createImageBitmap', decode)
  vi.stubGlobal('document', { createElement: () => canvas })
  return { canvas, decode }
}

afterEach(() => vi.unstubAllGlobals())

describe('compressImage', () => {
  it('resizes to a 2,000 px longest side at quality 0.85, keeping name, type and rotation', async () => {
    const { canvas, decode } = stubCanvas(4000, 3000, 1000)
    const file = fileOf('image/jpeg', MB)
    const sent = await compressImage(file)
    expect([canvas.width, canvas.height, canvas.quality]).toEqual([2000, 1500, 0.85])
    expect(decode).toHaveBeenCalledWith(file, { imageOrientation: 'from-image' })
    expect([sent.name, sent.type, sent.size]).toEqual(['photo.jpg', 'image/jpeg', 1000])
  })
  it('takes a longer limit for floor plans and never scales up', async () => {
    const { canvas } = stubCanvas(3000, 6000, 1000)
    await compressImage(fileOf('image/png', MB), 2560)
    expect([canvas.width, canvas.height]).toEqual([1280, 2560])
    const small = stubCanvas(800, 600, 1000)
    await compressImage(fileOf('image/webp', MB))
    expect([small.canvas.width, small.canvas.height]).toEqual([800, 600])
  })
  it('leaves PDFs, other files and images of 500 KB or less alone', async () => {
    const { decode } = stubCanvas(4000, 3000, 10)
    for (const file of [fileOf('application/pdf', MB), fileOf('image/gif', MB), fileOf('image/jpeg', 500 * 1024)]) expect(await compressImage(file)).toBe(file)
    expect(decode).not.toHaveBeenCalled()
  })
  it('sends the original when the result is larger, another type, or decoding fails', async () => {
    const file = fileOf('image/webp', MB)
    stubCanvas(4000, 3000, 2 * MB)
    expect(await compressImage(file)).toBe(file)
    stubCanvas(4000, 3000, 10, 'image/png')
    expect(await compressImage(file)).toBe(file)
    vi.stubGlobal('createImageBitmap', async () => { throw new Error('broken') })
    expect(await compressImage(file)).toBe(file)
  })
})

describe('animated PNG', () => {
  const chunk = (type: string, length = 0) => [0, 0, 0, length, ...[...type].map(letter => letter.charCodeAt(0)), ...new Array(length + 4).fill(0)]
  const png = (...chunks: number[][]) => new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...chunks.flat()]), new Uint8Array(MB)], 'a.png', { type: 'image/png' })

  it('goes out unchanged when acTL comes before the image data', async () => {
    const { decode } = stubCanvas(4000, 3000, 10)
    const file = png(chunk('IHDR', 13), chunk('acTL', 8), chunk('IDAT', 4))
    expect(await compressImage(file)).toBe(file)
    expect(decode).not.toHaveBeenCalled()
  })
  it('a still PNG is compressed, whatever follows its image data', async () => {
    stubCanvas(4000, 3000, 10)
    expect((await compressImage(png(chunk('IHDR', 13), chunk('IDAT', 4), chunk('acTL', 8)))).size).toBe(10)
  })
})
