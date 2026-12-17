import { timingSafeEqual } from 'node:crypto'
import type { Firestore } from 'firebase-admin/firestore'
import { awayToday } from './googleAdsLib'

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

