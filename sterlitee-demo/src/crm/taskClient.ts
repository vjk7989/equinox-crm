import { useEffect, useState } from 'react'
import { addDoc, collection, onSnapshot, orderBy, query, serverTimestamp } from 'firebase/firestore'
import { httpsCallable } from 'firebase/functions'
import { getDownloadURL, listAll, ref, uploadBytes } from 'firebase/storage'
import { db, functions, storage } from '../firebase'
import type { Recurrence } from '../../functions/src/tasks/recurrenceLib'
import type { Definition } from '../../functions/src/tasks/workflowLib'
import { compressImage } from '../imageCompress'
import { filePath, MAX_FILE_BYTES } from './customFieldInputs'

export const MAX_COMMENT = 1000
export type TaskComment = { id: string; text: string; byName: string; at: string }

// The server's own words, so "Finish these first: ..." reaches the person.
async function call<TResult>(name: string, data: object): Promise<TResult> {
  try {
    return (await httpsCallable<object, TResult>(functions, name)(data)).data
  } catch (caught) {
    const { code, message } = caught as { code?: string; message?: string }
    throw new Error(message && code !== 'functions/internal' && code !== 'functions/unavailable' ? message : 'Request failed. Try again.')
  }
}

export const closeTask = (id: string) => call<{ status: 'done' | 'pending-approval' }>('taskClose', { id })
export const saveTaskGuards = (id: string, guards: { dependsOn?: string[]; approvalRequired?: boolean }) => call('taskGuardsSave', { id, ...guards })
export type RecurringTask = Omit<Recurrence, 'interval'> & { interval: number; id?: string; version?: number }
export const listRecurring = async () => (await call<{ recurrences: RecurringTask[] }>('taskRecurrenceList', {})).recurrences
export const saveRecurring = (definition: RecurringTask) => call('taskRecurrenceSave', definition)

const commentsOf = (taskId: string) => collection(db, 'crm_tasks', taskId, 'comments')

export function useTaskComments(taskId: string) {
  const [comments, setComments] = useState<TaskComment[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => onSnapshot(query(commentsOf(taskId), orderBy('at')), snapshot => setComments(snapshot.docs.map(item => {
    const data = item.data({ serverTimestamps: 'estimate' })
    return { id: item.id, text: String(data.text ?? ''), byName: String(data.byName ?? data.by ?? ''), at: data.at?.toDate?.().toISOString() ?? '' }
  })), () => setFailed(true)), [taskId])
  return { comments, failed }
}

export const addTaskComment = (taskId: string, text: string, by: string, byName: string) =>
  addDoc(commentsOf(taskId), { text: text.trim().slice(0, MAX_COMMENT), by: by.toLowerCase(), byName, at: serverTimestamp() })

const folder = (taskId: string) => `custom/tasks/${taskId}/files`
export const listTaskFiles = async (taskId: string) => (await listAll(ref(storage, folder(taskId)))).items.map(item => ({ path: item.fullPath, name: item.name.replace(/^\d+-/, '') })).sort((a, b) => a.path.localeCompare(b.path))
export const openTaskFile = async (path: string) => { window.open(await getDownloadURL(ref(storage, path)), '_blank', 'noopener') }
// The same types the other record files take.
export const TASK_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png']

export async function uploadTaskFile(taskId: string, file: File) {
  if (!TASK_FILE_TYPES.includes(file.type)) throw new Error('Only PDF, JPG or PNG files can be added')
  const sent = await compressImage(file)
  if (sent.size > MAX_FILE_BYTES) throw new Error('Files can be 10 MB at most')
  // The time prefix keeps two files of the same name apart.
  await uploadBytes(ref(storage, filePath('tasks', taskId, 'files', `${Date.now()}-${file.name}`)), sent)
}

export const completeStep = (runId: string, step: number, note: string) => call('workflowStepDone', { runId, step, ...(note.trim() ? { note: note.trim() } : {}) })

// revisions (earlier texts) are shown when the server sends them.
export type WorkReportRow = { id: string; email: string; date: string; done: string; pending: string; version: number; updatedAt: string; edits: number; revisions?: { at: string; done: string; pending: string }[] }
export const listReports = (request: { from: string; to: string; email?: string }) => call<{ reports: WorkReportRow[]; team: string[] }>('workReportList', request)
export const saveReport = (report: { date: string; done: string; pending: string; version?: number }) => call('workReportSave', report)

export type WorkflowDefinition = Definition & { id?: string; version?: number; archived?: boolean }
export type WorkflowRun = { id: string; name: string; title: string; status: 'running' | 'attention' | 'done' | 'cancelled' | 'rejected'; startedBy: string; startedAt: string; index: number; steps: { title: string; status: string; kind: string }[] }
export const listWorkflows = (status: string) => call<{ workflows: WorkflowDefinition[]; runs: WorkflowRun[]; more: boolean }>('workflowList', { status })
export const saveWorkflow = (definition: WorkflowDefinition) => call('workflowSave', definition)
export const archiveWorkflow = (id: string, version: number, archived: boolean) => call('workflowArchive', { id, version, archived })
export const startWorkflow = (request: { workflowId: string; requestId: string; title: string; projectId: string; departmentId: string; priority: string; amount: number }) => call('workflowStart', request)
export const cancelWorkflow = (runId: string, reason: string) => call('workflowCancel', { runId, reason })
