import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

export type StaffResult = { ok: true } | { ok: false; error: string }

// Admin-only callables; the server enforces the admin check, these only relay its message.
async function call(name: string, data: object): Promise<StaffResult> {
  try {
    await httpsCallable(functions, name)(data)
    return { ok: true }
  } catch (caught) {
    const { code, message } = caught as { code?: string; message?: string }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    return { ok: false, error: code?.startsWith('functions/') && message ? message : 'Request failed. Try again.' }
  }
}

export const createStaffUser = (input: { name: string; email: string; username: string; role: string; tempPassword: string }) => call('adminCreateUser', input)
export const resetStaffPassword = (email: string, tempPassword: string) => call('adminResetPassword', { email, tempPassword })
export const setStaffDisabled = (email: string, disabled: boolean) => call('adminSetDisabled', { email, disabled })
export const deleteStaffUser = (email: string) => call('adminDeleteUser', { email })
