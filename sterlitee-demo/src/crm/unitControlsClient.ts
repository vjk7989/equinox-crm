import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'

export type UnitControlResult = { ok: true; until?: number } | { ok: false; error: string }

// The unitControl callable checks roles, restrictions and block rules; these only relay its message.
async function call(data: { action: string; unitId: string; leadId?: string; typeId?: string; reason?: string; ownerParty?: string; ownerSharePct?: number }): Promise<UnitControlResult> {
  try {
    const response = await httpsCallable(functions, 'unitControl')(data)
    return { ok: true, until: (response.data as { until?: number } | null)?.until }
  } catch (caught) {
    const { code, message } = (caught && typeof caught === 'object' ? caught : {}) as { code?: unknown; message?: unknown }
    if (code === 'functions/permission-denied') return { ok: false, error: 'Not permitted' }
    if (code === 'functions/deadline-exceeded') return { ok: false, error: 'Request timed out. Try again.' }
    const name = typeof code === 'string' ? code.replace(/^functions\//, '') : ''
    // The SDK's own network errors carry the bare code name as their message.
    const raw = typeof code === 'string' && code.startsWith('functions/') && typeof message === 'string' && message.trim() && message !== name && !['functions/internal', 'functions/unavailable'].includes(code)
    return { ok: false, error: raw ? message as string : 'Request failed. Try again.' }
  }
}

export const blockUnit = (unitId: string, leadId?: string) => call({ action: 'block', unitId, ...(leadId ? { leadId } : {}) })
export const extendBlock = (unitId: string) => call({ action: 'extend', unitId })
export const releaseBlock = (unitId: string) => call({ action: 'release', unitId })
export const restrictUnit = (unitId: string, typeId: string, reason: string) => call({ action: 'restrict', unitId, typeId, reason })
export const allocateUnit = (unitId: string, ownerParty: string, ownerSharePct?: number) => call({ action: 'allocate', unitId, ownerParty, ...(ownerSharePct === undefined ? {} : { ownerSharePct }) })
