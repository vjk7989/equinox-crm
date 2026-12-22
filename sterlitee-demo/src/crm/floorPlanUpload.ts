import { ref, uploadBytes } from 'firebase/storage'
import { storage } from '../firebase'
import { compressImage } from '../imageCompress'
import type { FloorPlan } from '../../functions/src/crm/villaTypesLib'

// Mirrors storage.rules for villa-types/{typeId}/{file}: admin only, these types, 15 MB at most.
export const FLOOR_PLAN_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
export const MAX_FLOOR_PLAN_BYTES = 15 * 1024 * 1024
const TYPE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/
const MAX_NAME = 80

export function validateFloorPlan(file: { type: string; size: number }): string | null {
  if (!FLOOR_PLAN_TYPES.includes(file.type)) return 'Only PNG, JPEG, WebP or PDF files can be uploaded'
  if (!(file.size > 0)) return 'This file is empty'
  if (file.size > MAX_FLOOR_PLAN_BYTES) return 'Files can be 15 MB at most'
  return null
}

const randomId = () => Math.random().toString(36).slice(2, 8).padEnd(6, '0')

const EXTENSION: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'application/pdf': '.pdf' }
const KNOWN_EXTENSION = /\.(png|jpe?g|webp|pdf)$/i

// Only [A-Za-z0-9._-], no sub-folders, no "..", a short random prefix so a new upload never overwrites an old one.
// With a content type, the stored extension comes from it (x.pdf.exe sent as a PDF becomes x.pdf), never from the file name.
export function safeFileName(name: string, random: string = randomId(), type?: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  let clean = base.replace(/[^A-Za-z0-9._-]/g, '_').replace(/\.{2,}/g, '.').replace(/^\.+/, '')
  const extension = type ? EXTENSION[type] : undefined
  if (extension) {
    clean = clean.replace(/\.[A-Za-z0-9_-]*$/, '')
    while (KNOWN_EXTENSION.test(clean)) clean = clean.replace(KNOWN_EXTENSION, '')
    clean = `${(clean.replace(/\.+$/, '') || 'plan').slice(0, MAX_NAME - extension.length)}${extension}`
  } else clean = clean.slice(-MAX_NAME)
  return `${random.replace(/[^A-Za-z0-9]/g, '').slice(0, 8) || '0'}-${clean || 'plan'}`
}

export function floorPlanPath(typeId: string, name: string, random?: string, type?: string): string {
  if (!TYPE_ID.test(typeId)) throw new Error('This villa type has no valid id')
  return `villa-types/${typeId}/${safeFileName(name, random, type)}`
}

export const floorPlanKind = (file: { type: string }): FloorPlan['kind'] => (file.type === 'application/pdf' ? 'pdf' : 'image')

// Uploads one file and returns the plan row to store on the type. Throws a message the admin can read.
export async function uploadFloorPlan(typeId: string, file: File, label: string): Promise<FloorPlan> {
  const sent = await compressImage(file, 2560)
  const problem = validateFloorPlan(sent)
  if (problem) throw new Error(problem)
  const path = floorPlanPath(typeId, file.name, undefined, file.type)
  try {
    await uploadBytes(ref(storage, path), sent, { contentType: file.type })
  } catch {
    throw new Error('Upload failed. Check your connection and try again')
  }
  return { label: label.trim() || file.name.replace(/\.[^.]+$/, '').slice(0, 60) || 'Plan', path, kind: floorPlanKind(file) }
}
