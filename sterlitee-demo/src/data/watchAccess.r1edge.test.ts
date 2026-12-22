import { describe, expect, it, vi } from 'vitest'

const remote = vi.hoisted(() => ({ answerRole: (() => undefined) as (role: string) => void, sendSettings: () => undefined as void }))
vi.mock('../firebase', () => ({ db: {} }))
vi.mock('firebase/firestore', async original => ({
  ...(await original<object>()),
  doc: () => ({}),
  getDoc: () => new Promise(resolve => { remote.answerRole = role => resolve({ exists: () => true, data: () => ({ role }) }) }),
  onSnapshot: (_target: unknown, onNext: (snapshot: unknown) => void) => { remote.sendSettings = () => onNext({ data: () => ({ doc: {} }) }); return () => undefined },
}))

import { watchAccess } from './crmCollections'

describe('watchAccess', () => {
  // A blank role reads no lead collection, so the app would treat the unopened lists as loaded and empty.
  it('reports nothing until the role is known, even when the settings answer first', async () => {
    const roles: string[] = []
    watchAccess('one@sterlitee.com', access => roles.push(access.role))
    remote.sendSettings()
    remote.answerRole('manager')
    await new Promise(resolve => setImmediate(resolve))
    expect(roles).toEqual(['manager'])
  })
})
