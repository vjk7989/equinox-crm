import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore'
import { useEffect, useState } from 'react'
import type { UnitEvent } from '../../../functions/src/crm/unitControlsLib'
import { db } from '../../firebase'

const MAX_EVENTS = 5000

// The ledger the reports read; listens only while `active`, so the grid costs no reads.
export function useUnitEvents(active: boolean): { events: UnitEvent[]; failed: boolean } {
  const [events, setEvents] = useState<UnitEvent[]>([])
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!active) return
    setFailed(false)
    return onSnapshot(query(collection(db, 'unit_events'), orderBy('at', 'desc'), limit(MAX_EVENTS)),
      snapshot => setEvents(snapshot.docs.map(row => row.data() as UnitEvent)),
      () => setFailed(true))
  }, [active])
  return { events, failed }
}
