import './options'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { FieldValue, getFirestore } from 'firebase-admin/firestore'
import { getStorage } from 'firebase-admin/storage'
import { onRequest, type Request } from 'firebase-functions/v2/https'
import type { Response } from 'express'
import { MAX_BODY_BYTES, MAX_FILES, MAX_FILE_BYTES, checkFile, cleanAnswers, findQuestion, missingRequired, parseRespondent, rateAllowed, safeFileName, type Bank, type FileRef } from './qLib'

const BANK_DOC = 'shared_documents/questionnaire'
const ADMIN_EMAIL = 'info@sterlitee.com'
const hits = new Map<string, { start: number; count: number }>()

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
// The admin-edited copy is trusted only if every module, section and question has the fields the rules read.
const isBank = (value: unknown): value is Bank => isObject(value) && Array.isArray(value.modules) && value.modules.length > 0
  && value.modules.every(mod => isObject(mod) && typeof mod.id === 'string' && Array.isArray(mod.sections)
    && mod.sections.every(section => isObject(section) && Array.isArray(section.questions)
      && section.questions.every(question => isObject(question) && typeof question.id === 'string' && typeof question.type === 'string')))

// The CRM admin edits the Firestore copy; the bundled file (copied into lib at build) is the fallback.
async function loadBank(): Promise<Bank> {
  const stored = (await getFirestore().doc(BANK_DOC).get()).data()?.doc
  if (isBank(stored)) return stored
  if (stored !== undefined) console.warn('questionnaire: the stored question bank is malformed, using the bundled one')
  return JSON.parse(readFileSync(join(__dirname, 'questions.json'), 'utf8')) as Bank
}

function guard(req: Request, res: Response, method: 'GET' | 'POST'): boolean {
  res.set('Access-Control-Allow-Origin', '*')
  res.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
  res.set('Access-Control-Allow-Headers', 'Content-Type')
  res.set('Access-Control-Max-Age', '3600')
  if (req.method === 'OPTIONS') { res.status(204).send(''); return false }
  if (req.method !== method) { res.status(405).json({ message: `${method} only` }); return false }
  // Google's front end appends the real client address last; earlier entries are whatever the client sent.
  const ip = (req.get('x-forwarded-for') ?? '').split(',').pop()?.trim() || req.ip || 'unknown'
  if (!rateAllowed(hits, ip, Date.now())) { res.status(429).json({ message: 'Too many requests. Please wait a minute.' }); return false }
  if (method === 'POST') {
    const length = Number(req.get('content-length') ?? 0)
    if (length > MAX_BODY_BYTES || JSON.stringify(req.body ?? {}).length > MAX_BODY_BYTES) { res.status(413).json({ message: 'Request too large' }); return false }
  }
  return true
}

type Body = Record<string, unknown>
const bodyOf = (req: Request): Body => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? (req.body as Body) : {})

// Loads the response and checks the edit key in constant time; sends the error itself and returns null on failure.
async function authorise(body: Body, res: Response, allowLocked = false) {
  const id = typeof body.id === 'string' ? body.id : ''
  const key = typeof body.editKey === 'string' ? body.editKey : ''
  if (!/^[A-Za-z0-9]{10,40}$/.test(id) || !key) { res.status(400).json({ message: 'id and editKey are required' }); return null }
  const ref = getFirestore().doc(`questionnaire_responses/${id}`)
  const snap = await ref.get()
  const data = snap.data()
  const expected = Buffer.from(String(data?.editKeyHash ?? ''), 'hex')
  const given = Buffer.from(sha256(key), 'hex')
  if (!data || expected.length !== given.length || !timingSafeEqual(expected, given)) { res.status(403).json({ message: 'This link is not valid' }); return null }
  if (data.locked === true && !allowLocked) { res.status(423).json({ message: 'This response is locked' }); return null }
  return { ref, data }
}

export const qConfig = onRequest(async (req, res) => {
  if (!guard(req, res, 'GET')) return
  try {
    res.set('Cache-Control', 'no-store')
    res.status(200).json(await loadBank())
  } catch (error) {
    console.error('qConfig failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})

// Resume: the id and editKey from the personal link return the saved response (also when locked, read-only).
export const qLoad = onRequest(async (req, res) => {
  if (!guard(req, res, 'POST')) return
  try {
    const auth = await authorise(bodyOf(req), res, true)
    if (!auth) return
    const { moduleId, respondent, answers, files, status, locked } = auth.data
    res.status(200).json({ ok: true, id: auth.ref.id, moduleId, respondent, answers: answers ?? {}, files: files ?? {}, status, locked: locked === true })
  } catch (error) {
    console.error('qLoad failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})

export const qSave = onRequest(async (req, res) => {
  if (!guard(req, res, 'POST')) return
  try {
    const body = bodyOf(req)
    const bank = await loadBank()
    const existing = typeof body.id === 'string' && body.id ? await authorise(body, res) : null
    if (typeof body.id === 'string' && body.id && !existing) return
    const moduleId = existing ? String(existing.data.moduleId) : String(body.moduleId ?? '')
    if (!bank.modules.some(mod => mod.id === moduleId)) { res.status(400).json({ message: 'Unknown module' }); return }
    const respondent = parseRespondent(body.respondent)
    if ('error' in respondent) { res.status(400).json({ message: respondent.error }); return }
    const cleaned = cleanAnswers(bank, moduleId, body.answers ?? {})
    if ('error' in cleaned) { res.status(400).json({ message: cleaned.error }); return }

    if (!existing) {
      const editKey = randomBytes(32).toString('hex')
      const ref = getFirestore().collection('questionnaire_responses').doc()
      await ref.set({ moduleId, respondent, answers: cleaned.answers, files: {}, status: 'draft', locked: false, created: FieldValue.serverTimestamp(), updated: FieldValue.serverTimestamp(), editKeyHash: sha256(editKey) })
      res.status(200).json({ ok: true, id: ref.id, editKey, status: 'draft' })
      return
    }
    // Files are only ever added by qUploadUrl; the client may keep or remove entries it sees, never invent them.
    const sent = isObject(body.files) ? body.files : null
    // A submitted response that no longer has every required answer goes back to draft (submittedAt stays as history).
    const reopen = existing.data.status === 'submitted' && missingRequired(bank, moduleId, cleaned.answers).length > 0
    await existing.ref.update({ respondent, answers: cleaned.answers, updated: FieldValue.serverTimestamp(), ...(reopen ? { status: 'draft' } : {}) })
    // Removal reads and writes the files map in one transaction so it cannot undo a concurrent upload. The map is written whole:
    // question ids contain dots, which a field-path key would split into nested fields.
    let files = (existing.data.files ?? {}) as Record<string, FileRef[]>
    if (sent) {
      files = await getFirestore().runTransaction(async tx => {
        const fresh = ((await tx.get(existing.ref)).data()?.files ?? {}) as Record<string, FileRef[]>
        const next: Record<string, FileRef[]> = {}
        for (const [questionId, list] of Object.entries(fresh)) {
          const wanted = Array.isArray(sent[questionId]) ? new Set((sent[questionId] as { path?: unknown }[]).map(file => file?.path)) : null
          next[questionId] = wanted ? list.filter(file => wanted.has(file.path)) : list
        }
        if (JSON.stringify(next) !== JSON.stringify(fresh)) tx.update(existing.ref, { files: next })
        return next
      })
    }
    res.status(200).json({ ok: true, id: existing.ref.id, status: reopen ? 'draft' : existing.data.status, files })
  } catch (error) {
    console.error('qSave failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})

export const qUploadUrl = onRequest(async (req, res) => {
  if (!guard(req, res, 'POST')) return
  try {
    const body = bodyOf(req)
    const name = typeof body.name === 'string' ? body.name : ''
    const type = typeof body.type === 'string' ? body.type : ''
    const problem = checkFile(name, Number(body.size), type)
    if (problem) { res.status(400).json({ message: problem }); return }
    const auth = await authorise(body, res)
    if (!auth) return
    const question = findQuestion(await loadBank(), String(auth.data.moduleId), String(body.questionId ?? ''))
    if (!question?.upload) { res.status(400).json({ message: 'This question does not take files' }); return }

    const path = `questionnaire/${auth.ref.id}/${question.id}/${randomUUID()}-${safeFileName(name)}`
    const file: FileRef = { path, name: name.slice(0, 200), size: Number(body.size), type }
    // Sign first: if signing fails, nothing is recorded on the response.
    const [url] = await getStorage().bucket().file(path).getSignedUrl({
      version: 'v4', action: 'write', expires: Date.now() + 15 * 60_000, contentType: type || 'application/octet-stream',
      // Storage rejects a body larger than the declared size, since the declared size is client-controlled.
      extensionHeaders: { 'x-goog-content-length-range': `0,${Math.min(file.size, MAX_FILE_BYTES)}` },
    })
    // The entry is recorded now (not after the PUT) so a client can never point a response at a path it did not get from us.
    const added = await getFirestore().runTransaction(async tx => {
      const fresh = (await tx.get(auth.ref)).data()
      const all = (fresh?.files ?? {}) as Record<string, FileRef[]>
      const list = all[question.id] ?? []
      if (list.length >= MAX_FILES) return false
      // Whole map, not a "files.<id>" path: question ids contain dots.
      tx.update(auth.ref, { files: { ...all, [question.id]: [...list, file] }, updated: FieldValue.serverTimestamp() })
      return true
    })
    if (!added) { res.status(400).json({ message: `At most ${MAX_FILES} files per question` }); return }
    res.status(200).json({ ok: true, url, file, contentType: type || 'application/octet-stream', sizeRange: `0,${Math.min(file.size, MAX_FILE_BYTES)}` })
  } catch (error) {
    console.error('qUploadUrl failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})

export const qSubmit = onRequest(async (req, res) => {
  if (!guard(req, res, 'POST')) return
  try {
    const auth = await authorise(bodyOf(req), res)
    if (!auth) return
    const moduleId = String(auth.data.moduleId)
    const bank = await loadBank()
    const missing = missingRequired(bank, moduleId, (auth.data.answers ?? {}) as Record<string, unknown>)
    if (missing.length) { res.status(400).json({ message: 'Some required questions are not answered', missing }); return }
    const first = auth.data.status !== 'submitted'
    await auth.ref.update({ status: 'submitted', submittedAt: FieldValue.serverTimestamp(), updated: FieldValue.serverTimestamp() })
    if (first) {
      const title = bank.modules.find(mod => mod.id === moduleId)?.title ?? moduleId
      const who = String((auth.data.respondent as { name?: string } | undefined)?.name ?? '')
      // Fixed id: a repeated submit overwrites instead of notifying twice.
      await getFirestore().doc(`notifications/q-${auth.ref.id}-submitted`).set({
        toEmail: ADMIN_EMAIL, kind: 'questionnaire_submitted', leadId: '', title: `Questionnaire submitted: ${title}${who ? ' by ' + who : ''}`, at: new Date().toISOString(), read: false,
      })
    }
    res.status(200).json({ ok: true, status: 'submitted' })
  } catch (error) {
    console.error('qSubmit failed', error)
    res.status(500).json({ message: 'Internal error' })
  }
})
