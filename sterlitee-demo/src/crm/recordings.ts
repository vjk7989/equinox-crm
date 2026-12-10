import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from '../config'

export const MAX_RECORDING_BYTES = 20 * 1024 * 1024
export const AUDIO_TYPES = ['audio/mpeg', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/wav', 'audio/x-wav', 'audio/webm', 'audio/ogg', 'audio/aac']
export const AUDIO_ACCEPT = '.mp3,.m4a,.mp4,.wav,.webm,.ogg,.aac,audio/*'

const EXTENSION_TYPES: Record<string, string> = { mp3: 'audio/mpeg', m4a: 'audio/x-m4a', mp4: 'audio/mp4', wav: 'audio/wav', webm: 'audio/webm', ogg: 'audio/ogg', aac: 'audio/aac' }
const UPLOAD_TIMEOUT_MS = 120000
const BUCKET = 'call-recordings'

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

export const recordingPath = (leadId: string, fileName: string) => `${sanitizeFileName(leadId)}/${Date.now()}-${sanitizeFileName(fileName)}`

export const publicRecordingUrl = (path: string) => `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`

export function uploadRecording(path: string, body: Blob, contentType: string, onProgress: (percent: number) => void): Promise<UploadResult> {
  return new Promise(resolve => {
    try {
      const request = new XMLHttpRequest()
      request.open('POST', `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}`)
      request.setRequestHeader('apikey', SUPABASE_PUBLISHABLE_KEY)
      request.setRequestHeader('Content-Type', contentType)
      request.timeout = UPLOAD_TIMEOUT_MS
      request.upload.onprogress = event => { if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100)) }
      request.onload = () => {
        if (request.status >= 200 && request.status < 300) resolve({ ok: true, path, url: publicRecordingUrl(path) })
        else if (request.status === 404) resolve({ ok: false, error: 'Recording storage is not available yet' })
        else resolve({ ok: false, error: `Upload failed (HTTP ${request.status})` })
      }
      request.onerror = () => resolve({ ok: false, error: 'Upload failed (network error)' })
      request.ontimeout = () => resolve({ ok: false, error: 'Upload timed out' })
      request.send(body)
    } catch {
      resolve({ ok: false, error: 'Upload failed' })
    }
  })
}
