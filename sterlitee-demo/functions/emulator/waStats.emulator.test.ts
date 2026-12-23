import { deleteApp, getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { afterAll, expect, it } from 'vitest'
import { purgeWaStats } from '../src/summary'

if (!getApps().length) initializeApp({ projectId: 'demo-regal-park' })
const db = getFirestore()
afterAll(async () => { await Promise.all(getApps().map(deleteApp)) })

it('keeps a week of sending counts and deletes older days', async () => {
  const days = ['2026-01-05', '2026-12-15', '2026-12-16', '2026-12-23']
  await Promise.all(days.map(day => db.doc(`wa_stats/${day}`).set({ recipients: { '919876543210': true } })))
  // 00:30 on the 23rd in India, still the 22nd in London.
  await purgeWaStats(db, new Date('2026-12-22T19:00:00Z'))
  expect((await db.collection('wa_stats').get()).docs.map(day => day.id)).toEqual(['2026-12-16', '2026-12-23'])
})
