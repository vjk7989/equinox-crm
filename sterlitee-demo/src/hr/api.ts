import { httpsCallable } from 'firebase/functions'
import { getDownloadURL, ref } from 'firebase/storage'
import { functions, storage } from '../firebase'

export type HrResult<TData = unknown> = { ok: true; data: TData } | { ok: false; error: string }

// The callables enforce who may do what; these wrappers only relay their messages.
async function call<TData>(name: string, data: object): Promise<HrResult<TData>> {
  try {
    const response = await httpsCallable(functions, name)(data)
    return { ok: true, data: response.data as TData }
  } catch (caught) {
    const { code, message } = caught as { code?: string; message?: string }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    return { ok: false, error: code?.startsWith('functions/') && message ? message : 'Request failed. Try again.' }
  }
}

export const hrSubmit = (input: { type: string; payload: Record<string, unknown> }) => call<{ id: string; status: string }>('hrSubmit', input)
export const hrDecide = (input: { id: string; decision: 'approve' | 'reject'; note?: string }) => call<unknown>('hrDecide', input)
export const hrClear = (input: { empId: string; dept: string; note?: string }) => call('hrClear', input)
export const hrPayrollCompute = (month: string) => call('hrPayrollCompute', { month })
export const hrPayrollApprove = (month: string) => call('hrPayrollApprove', { month })
export const hrFnf = (empId: string) => call('hrFnf', { empId })
export const hrIssueLetter = (input: { empId: string; templateId: string; email?: boolean | string }) => call<unknown>('hrIssueLetter', input)
export const hrOffboard = (input: { email: string; reassignTo?: string }) => call('hrOffboard', input)

// Files live under hr/... and the storage rules decide who may read them; the URL is short-lived.
export async function openStoredFile(path: string): Promise<HrResult<null>> {
  try {
    window.open(await getDownloadURL(ref(storage, path)), '_blank', 'noopener')
    return { ok: true, data: null }
  } catch {
    return { ok: false, error: 'Could not open the file' }
  }
}
