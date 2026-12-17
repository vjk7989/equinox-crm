import { describe, expect, it, vi } from 'vitest'
import { awayNames, sameKey } from './leadIntake'

type Rows = Record<string, Record<string, unknown>[]>
const fakeDb = (rows: Rows, fail?: Error) => ({
  collection: (name: string) => {
    const query = (filters: [string, unknown][]) => ({
      where: (field: string, _op: string, value: unknown) => query([...filters, [field, value]]),
      get: async () => {
        if (fail) throw fail
        return { docs: (rows[name] ?? []).filter(row => filters.every(([field, value]) => row[field] === value)).map(row => ({ id: String(row.id), data: () => row })) }
      },
    })
    return query([])
  },
})

describe('sameKey', () => {
  it('equal strings match; different, shorter, longer or empty do not', () => {
    expect(sameKey('secret-key', 'secret-key')).toBe(true)
    expect(sameKey('secret-kez', 'secret-key')).toBe(false)
    expect(sameKey('secret', 'secret-key')).toBe(false)
    expect(sameKey('secret-key-2', 'secret-key')).toBe(false)
    expect(sameKey('', 'secret-key')).toBe(false)
  })

  it('multi-byte characters compare by bytes without throwing', () => {
    expect(sameKey('ключ', 'ключ')).toBe(true)
    expect(sameKey('ключ', 'kluc')).toBe(false)
  })
})

describe('awayNames', () => {
  const today = '2026-12-17'

  it('names staff on approved leave today or marked absent by HR', async () => {
    const db = fakeDb({
      hr_requests: [{ id: 'R1', type: 'leave', status: 'approved', employeeEmail: 'ravi@example.com', payload: { from: today, to: today } }],
      hr_attendance: [{ id: 'A1', empId: 'E2', date: today, status: 'absent', source: 'hr' }, { id: 'A2', empId: 'E3', date: '2026-12-16', status: 'absent', source: 'hr' }],
      hr_employees: [{ id: 'E1', email: 'ravi@example.com', crmName: 'Ravi' }, { id: 'E2', email: 'meera@example.com', name: 'Meera' }, { id: 'E3', email: 'arjun@example.com', name: 'Arjun' }],
    })
    expect([...(await awayNames(db as never, today))].sort()).toEqual(['Meera', 'Ravi'])
  })

  it('a read failure means nobody is away, with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect((await awayNames(fakeDb({}, new Error('index missing')) as never, today)).size).toBe(0)
    expect(warn).toHaveBeenCalled()
    warn.mockRestore()
  })
})
