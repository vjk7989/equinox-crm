import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildScheduledRow, taskChanges, titleMissing, type ScheduleInput } from './schedule'

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const input = (over: Partial<ScheduleInput> = {}): ScheduleInput => ({ kind: 'task', leadId: '', leadName: '', project: '', start: '2026-12-18T05:00:00.000Z', minutes: 30, exec: 'Ravi', notes: '', ...over })

describe('task title', () => {
  it('is required when there is no lead, for every kind except a site visit', () => {
    for (const kind of ['call', 'meeting', 'task'] as const) expect(titleMissing({ kind, title: '  ', leadName: '' })).toBe(true)
    expect(titleMissing({ kind: 'site_visit', title: '', leadName: '' })).toBe(false)
  })
  it('is satisfied by a title or by a linked lead', () => {
    expect(titleMissing({ kind: 'task', title: 'Send brochure', leadName: '' })).toBe(false)
    expect(titleMissing({ kind: 'call', title: '', leadName: 'Asha' })).toBe(false)
  })
  it('is saved as typed, trimmed, instead of the bare kind label', () => {
    const built = buildScheduledRow(input({ title: '  Send brochure  ' }), 1)
    expect(built).toMatchObject({ table: 'tasks', row: { title: 'Send brochure' } })
  })
  it('the dialog disables Save and shows an inline error until it is valid', () => {
    const modal = read('./ScheduleModal.tsx')
    expect(modal).toContain('disabled={missingTitle}')
    expect(modal).toContain('role="alert" id="sch-err-title">Enter a title')
    expect(modal).toContain('aria-required')
  })
})

describe('editing a task', () => {
  it('writes title, kind, times, notes and status, and leaves the assignee and lead alone', () => {
    const result = taskChanges(input({ kind: 'meeting', title: 'Site walk', notes: ' bring keys ', status: 'Done', leadName: 'Asha', leadId: 'L1' }))
    expect(result).toEqual({ changes: { title: 'Site walk', kind: 'meeting', start: '2026-12-18T05:00:00.000Z', end: '2026-12-18T05:30:00.000Z', notes: 'bring keys', status: 'Done' } })
    expect('changes' in result && Object.keys(result.changes)).not.toContain('exec')
  })
  it('rejects a bad time like a new task does', () => expect(taskChanges(input({ start: 'nope', title: 'x' }))).toEqual({ error: 'Choose a date and time' }))
  it('the dialog prefills from the task and saves through patchTask', () => {
    const modal = read('./ScheduleModal.tsx')
    for (const prefill of ['task?.kind', 'task?.start', 'task?.title', 'task?.notes', 'task?.status', 'task?.exec', 'taskMinutes(task)']) expect(modal).toContain(prefill)
    expect(modal).toContain("editing ? 'Save changes'")
    const page = read('../pages/Tasks.tsx')
    // Through changeTask, which hands a guarded close to the server and patches the rest.
    expect(page).toContain('?? editing.row, result.changes)')
    expect(page).toContain('actions.patchTask(String(row.id), patch)')
  })
  it('the row has an Edit button with an aria-label, and no rules change was needed', () => {
    const page = read('../pages/Tasks.tsx')
    expect(page).toContain('aria-label={`Edit ${item.title}`}')
    // crm_tasks updates stay admin, manager and executive, own rows only for own-only roles.
    expect(read('../../firestore.rules')).toMatch(/match \/crm_tasks\/\{id\} \{[^}]*allow update: if crmWriter\(\) && ownsTarget\(resource\.data\) && ownsTarget\(request\.resource\.data\)/)
  })
})

describe('task notes', () => {
  it('show truncated in the row and are searched', () => {
    const page = read('../pages/Tasks.tsx')
    expect(page).toContain('className="tnote muted" title={item.notes}')
    expect(page).toContain('(item.title + item.lead + item.exec + item.notes)')
    expect(read('../styles.css')).toMatch(/\.task \.tnote\{[^}]*text-overflow:ellipsis/)
  })
})

describe('Sales exec on a new visit', () => {
  it('follows the picked lead and stays editable, because the saved exec is what the field holds', () => {
    const app = read('../App.tsx')
    expect(app).toContain('leadOwnerOption(lead, execOptions')
    expect(app).toContain('...(owner ? { exec: owner } : {})')
  })
})
