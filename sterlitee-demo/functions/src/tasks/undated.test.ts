import { describe, expect, it, vi } from 'vitest'
import * as fake from '../collection.testutil'

vi.mock('../options', () => ({}))
vi.mock('firebase-admin/firestore', async () => (await import('../collection.testutil')).firestoreMock)

const { runLadder } = await import('./ladder')
const { DEFAULT_ESCALATION, planDueTasks, planEscalations } = await import('../crm/notifyLib')
const { normaliseItems, planSync } = await import('../calendarLib')

const UNDATED = [undefined, '', 'soon', '1970-01-01', '1970-01-01T00:00', '1970-01-01T05:30', '1970-01-01T00:00:00.000Z']
const now = new Date('2026-12-22T06:00:00Z')
const data = (start: unknown) => ({ status: 'Open', start, execEmail: 'exe@x.com', leadId: 'L1' })
const stored = (start: unknown) => ({ tasks: { doc: { added: [{ id: 't', kind: 'call', title: 'T', exec: 'Exe', status: 'Open', start }] } } })

describe('a task with no date', () => {
  it.each(UNDATED)('start %j is never due, late or escalated', async start => {
    for (const at of [now, new Date(0), new Date('1970-01-02')]) {
      expect(planDueTasks([{ id: 't', data: data(start) }], at)).toEqual([])
      expect(planEscalations([{ id: 't', data: data(start) }], at, DEFAULT_ESCALATION, () => ['mgr@x.com'])).toEqual([])
    }
    fake.reset()
    fake.docs.set('shared_documents/crm_settings', { doc: { tasks: { escalationSteps: [{ afterHours: 1, role: 'admin' }] } } })
    fake.docs.set('allowlist/adm@x.com', { role: 'admin' })
    fake.docs.set('crm_tasks/t', { ...data(start), leadId: '' })
    await runLadder(fake.db, now)
    expect([...fake.docs.keys()].filter(path => path.startsWith('notifications/'))).toEqual([])
  })

  it.each(UNDATED)('start %j makes no calendar event, and removes one already made', start => {
    const items = normaliseItems(stored(start))
    expect(items).toEqual([])
    expect(planSync(items, { 'tasks:t': { calendarId: 'exe@x.com', eventId: 'e1', hash: 'h' } as never }, {}, now.getTime())).toMatchObject([{ type: 'delete', eventId: 'e1' }])
  })

  it('leaves dated tasks as they were', () => {
    expect(normaliseItems(stored('2026-12-23'))).toHaveLength(1)
    expect(planDueTasks([{ id: 't', data: data(now.toISOString()) }], now)).toHaveLength(1)
  })
})
