import { beforeEach, describe, expect, it, vi } from 'vitest'

// AC3 (reminders): an open task of an archived lead should not raise a task_due notification.
const fake = vi.hoisted(() => ({
  docs: new Map<string, Record<string, unknown>>(),
  creates: [] as string[],
  tasks: [] as Array<{ id: string; data: Record<string, unknown> }>,
  handlers: {} as Record<string, (event?: unknown) => Promise<void>>,
}))
vi.mock('./options', () => ({}))
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    doc: (path: string) => ({
      get: async () => ({ exists: fake.docs.has(path), data: () => fake.docs.get(path) }),
      set: async (data: Record<string, unknown>) => { fake.docs.set(path, data) },
      create: async (data: Record<string, unknown>) => {
        if (fake.docs.has(path)) throw Object.assign(new Error('ALREADY_EXISTS'), { code: 6 })
        fake.docs.set(path, data); fake.creates.push(path)
      },
    }),
    getAll: async (...refs: Array<{ get: () => Promise<unknown> }>) => Promise.all(refs.map(ref => ref.get())),
    collection: () => ({ where: () => ({ get: async () => ({ docs: fake.tasks.map(task => ({ id: task.id, data: () => task.data })) }) }) }),
  }),
}))
vi.mock('firebase-functions/v2/firestore', () => ({ onDocumentWritten: (path: string, handler: (event?: unknown) => Promise<void>) => { fake.handlers[path] = handler; return handler } }))
vi.mock('firebase-functions/v2/scheduler', () => ({ onSchedule: (_options: unknown, handler: (event?: unknown) => Promise<void>) => { fake.handlers.schedule = handler; return handler } }))

await import('./notify')
const NOW = new Date('2026-12-18T10:00:00.000Z')
const soon = new Date(NOW.getTime() + 5 * 60_000).toISOString()
const task = (id: string, leadId: string) => ({ id, data: { status: 'Open', execEmail: 'ravi@x.com', leadId, title: `Call ${leadId}`, start: soon } })

beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(NOW)
  fake.docs.clear(); fake.creates.length = 0; fake.tasks.length = 0
})

describe('task_due reminders and archived leads', () => {
  it('a live lead task due soon is notified (control)', async () => {
    fake.docs.set('crm_leads/live', { name: 'live' })
    fake.tasks.push(task('t-live', 'live'))
    await fake.handlers.schedule()
    expect(fake.creates).toEqual(['notifications/t-live-due'])
  })
  it('an archived lead task due soon is not notified', async () => {
    fake.docs.set('crm_leads/gone', { name: 'gone', archived: true })
    fake.tasks.push(task('t-gone', 'gone'))
    await fake.handlers.schedule()
    expect(fake.creates).toEqual([])
  })
})
