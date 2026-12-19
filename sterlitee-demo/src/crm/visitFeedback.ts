import { activeListItems, editableDefs, validateValues, type CustomValue, type FieldDef } from '../../functions/src/crm/customFieldsLib'
import type { Lists } from '../../functions/src/crm/listsLib'

type CustomValues = Record<string, CustomValue>

// Visit custom fields the admin puts in this section make up the feedback form.
export const FEEDBACK_SECTION = 'Feedback'

export const isFeedback = (def: FieldDef) => def.section.trim().toLowerCase() === FEEDBACK_SECTION.toLowerCase()

export const feedbackDefs = (fields: FieldDef[], role: string): FieldDef[] => editableDefs(fields, 'visits', role).filter(isFeedback)

// Completing needs every required feedback field; other visit fields are not checked here.
export function feedbackCheck(fields: FieldDef[], role: string, lists: Lists, existing: CustomValues, entered: CustomValues) {
  const defs = feedbackDefs(fields, role)
  const merged = { ...existing, ...entered }
  const checked = validateValues(defs, merged, role, { lists: activeListItems(lists), partial: false })
  return { ...checked, needsForm: defs.length > 0 }
}

// Check-in opens on the visit's own calendar day (local time) and while the visit is still open.
export function canCheckIn(visit: { when: string; status: string; checkedInAt?: string }, now: Date): boolean {
  if (visit.checkedInAt || !['Scheduled', 'Rescheduled'].includes(visit.status)) return false
  const when = new Date(visit.when)
  // A date-only value is that calendar day; a timestamp is read in local time.
  const dateOnly = /^\d{4}-\d{2}-\d{2}(T00:00(:00(\.0+)?)?(Z|\+00:00)?)?$/.test(visit.when)
  const day = dateOnly ? visit.when.slice(0, 10) : localDay(when)
  return day === localDay(now)
}

const localDay = (date: Date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

// Optional: resolves to null when the browser has no location, the user declines, or it takes too long. No maps API.
export function currentPlace(timeoutMs = 8000): Promise<{ lat: number; lng: number } | null> {
  return new Promise(resolve => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) return resolve(null)
    navigator.geolocation.getCurrentPosition(
      position => resolve({ lat: Number(position.coords.latitude.toFixed(5)), lng: Number(position.coords.longitude.toFixed(5)) }),
      () => resolve(null),
      { timeout: timeoutMs, maximumAge: 60_000 },
    )
  })
}
