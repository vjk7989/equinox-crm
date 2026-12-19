import { timingSafeEqual } from 'node:crypto'
import type { Firestore } from 'firebase-admin/firestore'
import { awayToday } from './googleAdsLib'
import { staffEmails } from './calendarLib'

export const sameKey = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

// Never blocks lead capture: if the HR data cannot be read, nobody is treated as away.
export async function awayNames(db: Firestore, today: string, caller: string): Promise<Set<string>> {
  try {
    const [leave, attendance, staff] = await Promise.all([
      db.collection('hr_requests').where('type', '==', 'leave').get(),
      db.collection('hr_attendance').where('date', '==', today).get(),
      db.collection('hr_employees').get(),
    ])
    return awayToday(today, leave.docs.map(item => item.data()), attendance.docs.map(item => item.data()), staff.docs.map(item => ({ id: item.id, ...item.data() })))
  } catch (error) {
    console.warn(`${caller}: could not read HR availability`, error)
    return new Set()
  }
}


// Duplicate lookups match on the last 10 digits so '+91 98765-00001' and '9876500001' are the same person.
export const phoneKey = (raw: string): string => raw.replace(/\D/g, '').slice(-10)
// Same rule as the browser: trimmed, lower case.
export const emailKey = (raw: unknown): string => String(raw ?? '').trim().toLowerCase()

// One repeat enquiry on a lead (the lead's `registrations` list). Written by the server only.
export type Registration = { at: string; source: string; campaign: string; button?: string }
export const registrationEntry = (at: string, source: string, campaign: string, button = ''): Registration => ({ at, source, campaign, ...(button ? { button } : {}) })

// Round-robin picks a display name; the row also carries the owner's email, which is what the security rules check.
// includeInvited: new leads belong to staff who have not signed in yet; offboard reassignment keeps Active-only.
export const execEmailFor = (accessDoc: unknown, name: string, includeInvited = false): string => (name ? staffEmails(accessDoc, { includeInvited })[name.trim().toLowerCase()] ?? '' : '')
