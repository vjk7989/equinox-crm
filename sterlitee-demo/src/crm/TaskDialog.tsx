import { useEffect, useState } from 'react'
import { useCrmSettings } from './crmSettings'
import { AssigneeOptions, assigneePatch, assigneeValue, type Staff } from './staff'
import { activeItems, labelOf, type ConfigItem } from '../../functions/src/crm/listsLib'
import { addTaskComment, completeStep, listTaskFiles, MAX_COMMENT, openTaskFile, saveTaskGuards, TASK_FILE_TYPES, uploadTaskFile, useTaskComments } from './taskClient'
import { useSubmit } from './useSubmit'
import { fmtDT } from '../data/util'
import { useMaskName } from './mask'
import { Dialog } from '../ui/Dialog'
import { Field } from '../ui/Field'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import '../styles/hr.css'
import '../styles/tasks.css'

type Row = Record<string, any>
type TaskDialogProps = {
  task: Row; staff: Staff[]; email: string
  // canEdit: may change the task; canReassign: may give it to someone else; canGuard: may set approval and dependencies.
  canEdit: boolean; canReassign: boolean; canGuard: boolean; canCompleteStep: boolean; others: Row[]; waiting: boolean; closeError: string
  // A returned promise resolves when the change is saved; nothing is returned when the server takes over.
  onPatch: (changes: Row) => void | Promise<void>; onStatus: (status: string) => void | Promise<void>; onEdit: () => void; onClose: () => void
}

// Built-in items are stored in lower case; they are shown with a capital, as other lists are.
export const shownLabel = (items: ConfigItem[], id: string) => {
  const label = labelOf(items, id)
  return items.find(item => item.id === id)?.system ? label.charAt(0).toUpperCase() + label.slice(1) : label
}

export function TaskDialog({ task, staff, email, canEdit, canReassign, canGuard, canCompleteStep, others, waiting, closeError, onPatch, onStatus, onEdit, onClose }: TaskDialogProps) {
  const { lists } = useCrmSettings()
  const name = useMaskName()
  const id = String(task.id)
  const { comments, failed } = useTaskComments(id)
  const [draft, setDraft] = useState('')
  const posting = useSubmit()
  const [files, setFiles] = useState<{ path: string; name: string }[]>([])
  const [fileError, setFileError] = useState('')
  const [uploading, setUploading] = useState(false)
  const loadFiles = () => listTaskFiles(id).then(setFiles, () => setFileError('Could not load the files'))
  useEffect(() => { void loadFiles() }, [id])
  const upload = async (file: File | undefined) => {
    if (!file) return
    setFileError('')
    setUploading(true)
    try {
      await uploadTaskFile(id, file)
      await loadFiles()
    } catch (error) {
      // Storage errors carry a code and technical wording; our own refusals are plain.
      setFileError(error instanceof Error && !('code' in error) ? error.message : 'The file could not be added. You may not have permission, or the connection dropped.')
    } finally {
      setUploading(false)
    }
  }
  const post = () => posting.submit(async () => {
    const sent = draft
    await addTaskComment(id, sent, email, staff.find(person => person.email === email.toLowerCase())?.name ?? email)
    // Anything typed while it was posting stays in the box.
    setDraft(typed => (typed.startsWith(sent) ? typed.slice(sent.length).trimStart() : typed))
  })
  const [saved, setSaved] = useState(false)
  const [guardError, setGuardError] = useState('')
  const [assignee, setAssignee] = useState('')
  // A failed save is reported by the store's own message, so only success is noted here.
  const note = (result: void | Promise<unknown>) => {
    setSaved(false)
    if (result) void result.then(() => setSaved(true), () => {})
  }
  const guard = (guards: { dependsOn?: string[]; approvalRequired?: boolean }) => {
    setGuardError('')
    note(saveTaskGuards(id, guards).catch((error: Error) => { setGuardError(error.message); throw error }))
  }
  const [stepNote, setStepNote] = useState('')
  const stepping = useSubmit()
  const [stepError, setStepError] = useState('')
  const finishStep = () => stepping.submit(async () => {
    setStepError('')
    try { await completeStep(String(task.workflowRunId), Number(task.workflowStep), stepNote); setStepNote('') } catch (error) { setStepError((error as Error).message) }
  })
  const archived = task.archived === 1
  const locked = !canEdit || archived
  const choice = (label: string, key: string, items: ConfigItem[]) => {
    const value = String(task[key] ?? '')
    return <label className="in"><span>{label}</span><select value={value} disabled={locked} onChange={event => note(onPatch({ [key]: event.target.value || null }))}>
      <option value="">–</option>
      {value && !items.some(item => item.id === value && item.active) && <option value={value}>{shownLabel(items, value)}</option>}
      {activeItems(items).map(item => <option key={item.id} value={item.id}>{shownLabel(items, item.id)}</option>)}
    </select></label>
  }
  const reassign = (to: string) => {
    const changes = assigneePatch(staff, to)
    if (!changes.execEmail) return
    const team = (task.teamEmails ?? []) as string[]
    note(onPatch(team.length ? { ...changes, teamEmails: [...new Set([String(changes.execEmail), ...team.filter(member => member !== task.execEmail)])] } : changes))
    setAssignee('')
  }
  const status = String(task.status)
  const current = assigneeValue(task, staff)
  const waitsFor = (task.dependsOn ?? []) as string[]
  const titleOf = (other: string) => {
    const found = others.find(item => item.id === other)
    return found ? `${name(String(found.title))}${found.status === 'Done' ? ' (done)' : ''}` : 'Another task'
  }
  const guardable = canGuard && !locked && !waiting && status !== 'Done' && status !== 'Cancelled' && !task.workflowRunId
  return (
    <Dialog title={name(String(task.title))} onClose={onClose} dirty={draft.trim() !== '' || assignee !== '' || stepNote.trim() !== ''}
      footer={canEdit || (!locked && status !== 'Cancelled') ? <>
        {canEdit && <Button onClick={() => { onPatch({ archived: archived ? 0 : 1 }); onClose() }}>{archived ? 'Restore' : 'Archive'}</Button>}
        {!locked && status !== 'Cancelled' && <Button onClick={onEdit}>Edit title and time</Button>}
      </> : undefined}>
      <div className="tsk-form">
      {waiting && <Banner tone="info">Waiting for approval. The task closes when it is approved.</Banner>}
      {closeError && <Banner tone="bad">{closeError}</Banner>}
      {saved && <Banner tone="good">Saved</Banner>}
      {canCompleteStep && task.workflowRunId && !archived && status !== 'Done' && status !== 'Cancelled' && <>
        <Field label="Note for this workflow step"><textarea aria-label="Note for this workflow step" rows={2} maxLength={500} value={stepNote} onChange={event => setStepNote(event.target.value)} /></Field>
        <Button variant="primary" busy={stepping.busy} onClick={() => { void finishStep() }}>{[task.execEmail, ...(task.teamEmails ?? [])].includes(email.toLowerCase()) ? 'Complete step' : `Complete step (assigned to ${task.exec})`}</Button>
        {stepError && <Banner tone="bad">{stepError}</Banner>}
      </>}
      <label className="in"><span>Assigned to</span><select value={assignee || current} disabled={locked || !canReassign} onChange={event => { setSaved(false); setAssignee(event.target.value === current ? '' : event.target.value) }}><AssigneeOptions record={task} staff={staff} /></select></label>
      {assignee && !staff.some(person => person.email === assignee) && <Banner tone="bad">That person is no longer available. Choose someone else.</Banner>}
      {assignee && <div className="hr-actions">{staff.some(person => person.email === assignee) && <Button variant="primary" onClick={() => reassign(assignee)}>Save new assignee</Button>}<Button onClick={() => setAssignee('')}>Undo</Button></div>}
      <label className="in"><span>Status</span><select value={status} disabled={locked || waiting} onChange={event => note(onStatus(event.target.value))}>
        {!lists.taskStatuses.some(item => item.id === status && item.active) && <option value={status}>{labelOf(lists.taskStatuses, status)}</option>}
        {activeItems(lists.taskStatuses).map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select></label>
      {choice('Priority', 'priority', lists.taskPriorities)}
      {choice('Department', 'departmentId', lists.departments)}
      {choice('Project', 'projectId', lists.projects)}
      <div className="in"><span>When</span><span>{task.start ? fmtDT(String(task.start)) : 'No date'}</span></div>
      {task.notes && <p>{name(String(task.notes))}</p>}
      {guardable ? <label className="hr-check"><input type="checkbox" checked={task.approvalRequired === 1} onChange={event => guard({ approvalRequired: event.target.checked })} />Needs approval to close</label>
        : task.approvalRequired === 1 && <p className="muted">Needs approval to close</p>}
      {(guardable || waitsFor.length > 0) && <h4>Waits for</h4>}
      {waitsFor.map(other => <div className="cset-row" key={other}><span>{titleOf(other)}</span>{guardable && <Button size="sm" onClick={() => guard({ dependsOn: waitsFor.filter(item => item !== other) })}>Remove</Button>}</div>)}
      {guardable && <label className="in"><span>Add a task to wait for</span><select value="" onChange={event => { if (event.target.value) guard({ dependsOn: [...waitsFor, event.target.value] }) }}>
        <option value="">Choose…</option>
        {others.filter(item => item.id !== id && !waitsFor.includes(String(item.id)) && item.status !== 'Done' && item.status !== 'Cancelled').map(item => <option key={item.id} value={item.id}>{name(String(item.title))} · {item.exec}</option>)}
      </select></label>}
      {guardError && <Banner tone="bad">{guardError}</Banner>}
      <h4>Comments</h4>
      {failed && <Banner tone="bad">Could not load the comments</Banner>}
      {comments.map(comment => <p key={comment.id}><small className="muted">{comment.byName}{comment.at && ` · ${fmtDT(comment.at)}`}</small><br />{name(comment.text)}</p>)}
      <Field label="Add a comment" required><textarea aria-label="Add a comment" rows={2} maxLength={MAX_COMMENT} value={draft} onChange={event => setDraft(event.target.value)} /></Field>
      {posting.error && <Banner tone="bad">{posting.error}</Banner>}
      <Button busy={posting.busy} disabled={!draft.trim()} onClick={() => { void post() }}>Post comment</Button>
      <h4>Files</h4>
      {files.map(file => <Button key={file.path} onClick={() => { void openTaskFile(file.path).catch(() => setFileError('Could not open the file')) }}>{file.name}</Button>)}
      {canEdit && <input type="file" aria-label="Add a file" accept={TASK_FILE_TYPES.join(',')} disabled={uploading} onChange={event => { void upload(event.target.files?.[0]); event.target.value = '' }} />}
      {fileError && <Banner tone="bad">{fileError}</Banner>}
      </div>
    </Dialog>
  )
}
