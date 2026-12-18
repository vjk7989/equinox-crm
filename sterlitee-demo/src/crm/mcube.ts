import { httpsCallable } from 'firebase/functions'
import { functions } from '../firebase'
import type { TelephonySettings } from './crmSettings'

export type McubeCall = { callId: string; direction: 'Outbound' | 'Inbound'; answered: boolean; durationSec: number; recordingUrl: string; agent: string; dialstatus: string }

export const agentNumberFor = (telephony: TelephonySettings, email: string): string => telephony.agents[email.trim().toLowerCase()] ?? ''

export const canUseMcube = (telephony: TelephonySettings, email: string): boolean => telephony.enabled && agentNumberFor(telephony, email) !== ''

// Server errors arrive as Firebase errors whose message is already friendly; strip the "functions/..." prefix some SDK versions add.
export const mcubeErrorMessage = (caught: unknown): string => {
  const message = caught instanceof Error ? caught.message.replace(/^functions\/[\w-]+:\s*/, '').trim() : ''
  return message && message.toLowerCase() !== 'internal' ? message : 'Could not start the call. Try again.'
}

export async function startMcubeCall(leadId: string): Promise<{ ok: true; callId: string } | { ok: false; error: string }> {
  try {
    const result = await httpsCallable<{ leadId: string }, { ok?: boolean; callId?: string }>(functions, 'mcubeCall')({ leadId })
    return { ok: true, callId: String(result.data?.callId ?? '') }
  } catch (caught) {
    return { ok: false, error: mcubeErrorMessage(caught) }
  }
}

const str = (value: unknown) => (typeof value === 'string' ? value : '')

// Tolerant reader: the backend may add or omit fields. Returns null for anything that is not an MCube call record.
export function readMcubeCall(meta: Record<string, unknown> | null | undefined): McubeCall | null {
  if (!meta || !str(meta.mcubeCallId)) return null
  const dialstatus = str(meta.dialstatus)
  const seconds = Number(meta.durationSec)
  return {
    callId: str(meta.mcubeCallId),
    direction: str(meta.direction).toLowerCase() === 'inbound' ? 'Inbound' : 'Outbound',
    answered: /^answer/i.test(dialstatus),
    durationSec: Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : 0,
    recordingUrl: /^https?:\/\//i.test(str(meta.recordingUrl)) ? str(meta.recordingUrl) : '',
    agent: str(meta.agent),
    dialstatus,
  }
}

export const formatCallDuration = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`

export const mcubeCallSummary = (call: McubeCall): string =>
  [`${call.direction} call`, call.answered ? 'Answered' : 'Missed', formatCallDuration(call.durationSec), call.agent].filter(Boolean).join(' · ')

export const canHearRecordings = (telephony: TelephonySettings, isManagerOrAdmin: boolean): boolean => telephony.recordingsVisibleTo === 'team' || isManagerOrAdmin
