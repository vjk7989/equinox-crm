const COMPRESSIBLE = ['image/jpeg', 'image/png', 'image/webp']
const MIN_BYTES = 500 * 1024
const QUALITY = 0.85

const textAt = async (file: File, start: number, end: number) => new Uint8Array(await file.slice(start, end).arrayBuffer())
const ascii = (bytes: Uint8Array, start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end))

// A canvas holds one frame, so an animation has to go out as it is.
async function isAnimated(file: File): Promise<boolean> {
  if (file.type === 'image/webp') {
    const head = await textAt(file, 0, 21)
    return ascii(head, 12, 16) === 'VP8X' && (head[20] & 0x02) !== 0
  }
  if (file.type !== 'image/png') return false
  // Animated PNG announces itself with an acTL chunk ahead of the first image data.
  for (let offset = 8; offset + 8 <= file.size;) {
    const head = await textAt(file, offset, offset + 8)
    const type = ascii(head, 4, 8)
    if (type === 'acTL') return true
    if (type === 'IDAT' || !/^[A-Za-z]{4}$/.test(type)) return false
    offset += 12 + new DataView(head.buffer).getUint32(0)
  }
  return false
}

// Shrinks a large photo before upload, keeping its name and type. Anything that cannot be made smaller goes out as it is.
export async function compressImage(file: File, maxSide = 2000): Promise<File> {
  if (!COMPRESSIBLE.includes(file.type) || file.size <= MIN_BYTES) return file
  try {
    if (await isAnimated(file)) return file
    // from-image applies the phone's rotation tag, which the re-encoded file no longer carries.
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, file.type, QUALITY))
    // A browser that cannot write this type hands back a PNG instead.
    if (!blob || blob.type !== file.type || blob.size >= file.size) return file
    return new File([blob], file.name, { type: file.type, lastModified: file.lastModified })
  } catch {
    return file
  }
}
