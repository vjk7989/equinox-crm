import { getDownloadURL, ref, uploadBytesResumable } from 'firebase/storage'
import { storage } from '../firebase'

export const MAX_RECORDING_BYTES = 20 * 1024 * 1024
export const AUDIO_TYPES = ['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/wav', 'audio/x-wav', 'audio/webm', 'audio/ogg', 'audio/aac']
export const AUDIO_ACCEPT = '.mp3,.m4a,.mp4,.wav,.webm,.ogg,.aac,audio/*'

const EXTENSION_TYPES: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/x-m4a', mp4: 'audio/mp4', wav: 'audio/wav', webm: 'audio/webm', ogg: 'audio/ogg', aac: 'audio/aac' }
const UPLOAD_TIMEOUT_MS = 120000

export type UploadResult = { ok: true; url: string; path: string } | { ok: false; error: string }

export function audioTypeOf(file: File): string {
  const declared = file.type.split(';')[0].trim().toLowerCase()
  if (AUDIO_TYPES.includes(declared)) return declared
  if (declared && declared !== 'application/octet-stream') return ''
  const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
  return EXTENSION_TYPES[extension] ?? ''
}

export function validateRecordingFile(file: File): string {
  if (!audioTypeOf(file)) return 'Unsupported file type. Use MP3, M4A, WAV, WebM, OGG or AAC audio.'
  if (file.size > MAX_RECORDING_BYTES) return 'File is larger than 20 MB.'
  if (file.size === 0) return 'File is empty.'
  return ''
}

export const sanitizeFileName = (name: string) => name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+/, '').slice(-80) || 'recording'

export const recordingPath = (leadId: string, fileName: string) => `call-recordings/${sanitizeFileName(leadId)}/${Date.now()}-${sanitizeFileName(fileName)}`

export function uploadRecording(path: string, body: Blob, contentType: string, onProgress: (percent: number) => void): Promise<UploadResult> {
  return new Promise(resolve => {
    try {
      const task = uploadBytesResumable(ref(storage, path), body, { contentType })
      const timer = setTimeout(() => {
        task.cancel()
        resolve({ ok: false, error: 'Upload timed out' })
      }, UPLOAD_TIMEOUT_MS)
      task.on(
        'state_changed',
        snapshot => onProgress(Math.round((snapshot.bytesTransferred / snapshot.totalBytes) * 100)),
        error => {
          clearTimeout(timer)
          resolve({ ok: false, error: error.code === 'storage/unauthorized' ? 'Not permitted to upload recordings' : 'Upload failed' })
        },
        () => {
          clearTimeout(timer)
          getDownloadURL(task.snapshot.ref).then(url => resolve({ ok: true, path, url }), () => resolve({ ok: false, error: 'Upload failed' }))
        },
      )
    } catch {
      resolve({ ok: false, error: 'Upload failed' })
    }
  })
}
