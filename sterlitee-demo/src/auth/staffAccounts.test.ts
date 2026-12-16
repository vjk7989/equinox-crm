import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createStaffUser, deleteStaffUser, resetStaffPassword, setStaffDisabled } from './staffAccounts'

const fns = vi.hoisted(() => ({ call: vi.fn(), httpsCallable: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: fns.httpsCallable }))
vi.mock('../firebase', () => ({ functions: { name: 'functions' } }))

const INPUT = { name: 'Ravi', email: 'ravi@sterlitee.com', username: 'ravi.k', role: 'executive', tempPassword: 'Temp1234' }

beforeEach(() => {
  vi.clearAllMocks()
  fns.httpsCallable.mockReturnValue(fns.call)
  fns.call.mockResolvedValue({ data: { ok: true } })
})

describe('staff account wrappers (A12)', () => {
  it.each([
    ['createStaffUser', () => createStaffUser(INPUT), 'adminCreateUser', INPUT],
    ['resetStaffPassword', () => resetStaffPassword('ravi@sterlitee.com', 'Temp1234'), 'adminResetPassword', { email: 'ravi@sterlitee.com', tempPassword: 'Temp1234' }],
    ['setStaffDisabled', () => setStaffDisabled('ravi@sterlitee.com', true), 'adminSetDisabled', { email: 'ravi@sterlitee.com', disabled: true }],
    ['deleteStaffUser', () => deleteStaffUser('ravi@sterlitee.com'), 'adminDeleteUser', { email: 'ravi@sterlitee.com' }],
  ])('%s calls %s with the right arguments', async (_label, run, name, data) => {
    await expect(run()).resolves.toEqual({ ok: true })
    expect(fns.httpsCallable).toHaveBeenCalledWith({ name: 'functions' }, name)
    expect(fns.call).toHaveBeenCalledWith(data)
  })

  it('setStaffDisabled passes false through', async () => {
    await setStaffDisabled('ravi@sterlitee.com', false)
    expect(fns.call).toHaveBeenCalledWith({ email: 'ravi@sterlitee.com', disabled: false })
  })

  it('maps permission-denied to Not permitted', async () => {
    fns.call.mockRejectedValue({ code: 'functions/permission-denied', message: 'Admins only' })
    await expect(deleteStaffUser('x@y.com')).resolves.toEqual({ ok: false, error: 'Not permitted' })
  })

  it.each([
    ['functions/already-exists', 'That username is taken'],
    ['functions/invalid-argument', 'Unknown role'],
    ['functions/failed-precondition', 'The owner account cannot be deleted'],
  ])('relays the server message for %s', async (code, message) => {
    fns.call.mockRejectedValue({ code, message })
    await expect(createStaffUser(INPUT)).resolves.toEqual({ ok: false, error: message })
  })

  it.each([[{ code: 'functions/internal', message: '' }], [{ code: 'auth/network', message: 'raw' }], [new Error('boom')]])('falls back to a generic error for %j', async error => {
    fns.call.mockRejectedValue(error)
    await expect(resetStaffPassword('x@y.com', 'Temp1234')).resolves.toEqual({ ok: false, error: 'Request failed. Try again.' })
  })
})
