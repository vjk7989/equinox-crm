import { checkFile, type Answer, type Bank, type FileRef, type Respondent } from '../../functions/src/qLib'

const BASE = import.meta.env.VITE_Q_API ?? 'https://asia-south1-regal-park-crm.cloudfunctions.net'
// "npm run q:dev:mock" runs the site against an in-memory fake, for working on the screens without the deployed functions.
const MOCK = import.meta.env.MODE === 'mock'

export type Saved = { id: string; moduleId: string; respondent: Respondent; answers: Record<string, Answer>; files: Record<string, FileRef[]>; status: 'draft' | 'submitted'; locked: boolean }
export class ApiError extends Error { constructor(message: string, readonly status: number, readonly missing?: string[]) { super(message) } }

async function call<TResult>(name: string, body?: unknown): Promise<TResult> {
  const response = await fetch(`${BASE}/${name}`, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new ApiError(data.message ?? 'Something went wrong. Please try again.', response.status, data.missing)
  return data as TResult
}

const mockStore: { saved?: Saved } = {}
const mock = async <TResult,>(value: TResult): Promise<TResult> => { await new Promise(resolve => setTimeout(resolve, 250)); return value }

export const getBank = (): Promise<Bank> => (MOCK ? import('../sample.json').then(module => mock(module.default as Bank)) : call<Bank>('qConfig'))

export type SavePayload = { id?: string; editKey?: string; moduleId: string; respondent: Respondent; answers: Record<string, Answer>; files: Record<string, FileRef[]> }
export async function saveResponse(payload: SavePayload): Promise<{ id: string; editKey?: string }> {
  if (MOCK) {
    mockStore.saved = { id: 'MOCKID1234567890', moduleId: payload.moduleId, respondent: payload.respondent, answers: payload.answers, files: payload.files, status: mockStore.saved?.status ?? 'draft', locked: false }
    return mock({ id: 'MOCKID1234567890', editKey: payload.editKey ? undefined : 'm'.repeat(64) })
  }
  return call('qSave', payload)
}
export const loadResponse = (id: string, editKey: string): Promise<Saved> => (MOCK && mockStore.saved ? mock(mockStore.saved) : call<Saved>('qLoad', { id, editKey }))
export async function submitResponse(id: string, editKey: string): Promise<void> {
  if (MOCK) { if (mockStore.saved) mockStore.saved.status = 'submitted'; await mock(0); return }
  await call('qSubmit', { id, editKey })
}

// Asks for a signed URL, then PUTs the file straight to Storage with progress.
export async function uploadFile(id: string, editKey: string, questionId: string, file: File, onProgress: (fraction: number) => void): Promise<FileRef> {
  const problem = checkFile(file.name, file.size, file.type)
  if (problem) throw new ApiError(problem, 400)
  if (MOCK) {
    for (let step = 1; step <= 4; step += 1) { await mock(0); onProgress(step / 4) }
    return { path: `mock/${questionId}/${file.name}`, name: file.name, size: file.size, type: file.type }
  }
  const granted = await call<{ url: string; file: FileRef; contentType: string; sizeRange?: string }>('qUploadUrl', { id, editKey, questionId, name: file.name, size: file.size, type: file.type })
  await new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest()
    request.open('PUT', granted.url)
    request.setRequestHeader('Content-Type', granted.contentType)
    // Part of the signature: Storage refuses the PUT without it.
    if (granted.sizeRange) request.setRequestHeader('x-goog-content-length-range', granted.sizeRange)
    request.upload.onprogress = event => { if (event.lengthComputable) onProgress(event.loaded / event.total) }
    request.onload = () => (request.status >= 200 && request.status < 300 ? resolve() : reject(new ApiError('The upload failed. Please try again.', request.status)))
    request.onerror = () => reject(new ApiError('The upload failed. Check your connection and try again.', 0))
    request.send(file)
  })
  return granted.file
}
