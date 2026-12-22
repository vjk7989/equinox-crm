import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

// The server's own words are shown; `people` comes with a "several people share this number" refusal.
export async function privacyCall<TResult>(name: string, data: object = {}): Promise<TResult> {
  try {
    return (await httpsCallable<object, TResult>(functions, name)(data)).data
  } catch (error) {
    const { message, code, details } = error as { message?: string; code?: string; details?: { people?: string[]; check?: string } }
    const plain = code === 'functions/deadline-exceeded' ? 'It took too long and may still be running. Refresh before trying again.'
      : message && code !== 'functions/internal' && code !== 'functions/unavailable' ? message : 'Request failed. Try again.'
    throw Object.assign(new Error(plain), { people: details?.people, check: details?.check, denied: code === 'functions/permission-denied' })
  }
}
