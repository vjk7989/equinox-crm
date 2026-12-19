import { describe, expect, it } from 'vitest'
import { hasOpenVisit } from './schedule'

// QA-05: an open visit is Scheduled or Rescheduled, matched by leadId, or by name only on legacy visits without leadId.
const lead = { id: 'L-1', name: 'Asha' }

describe('QA-05 hasOpenVisit', () => {
  it('Scheduled by leadId counts', () => expect(hasOpenVisit(lead, [{ leadId: 'L-1', lead: 'Asha', status: 'Scheduled' }])).toBe(true))
  it('Rescheduled by leadId counts', () => expect(hasOpenVisit(lead, [{ leadId: 'L-1', status: 'Rescheduled' }])).toBe(true))
  it('legacy visit (no leadId) matched by name counts', () => expect(hasOpenVisit(lead, [{ lead: 'Asha', status: 'Scheduled' }])).toBe(true))

  it.each(['Completed', 'No-show', 'Cancelled', 'Done', '', undefined])('status %s is not open', status => {
    expect(hasOpenVisit(lead, [{ leadId: 'L-1', status }, { lead: 'Asha', status }])).toBe(false)
  })

  it('status match is exact (lower-case "scheduled" is not a known status)', () => expect(hasOpenVisit(lead, [{ leadId: 'L-1', status: 'scheduled' }])).toBe(false))

  it('a visit for a different lead with the same name does not count when it carries leadId', () => {
    expect(hasOpenVisit(lead, [{ leadId: 'L-2', lead: 'Asha', status: 'Scheduled' }])).toBe(false)
  })

  it('leadId wins over name: own leadId with a stale name still counts', () => {
    expect(hasOpenVisit(lead, [{ leadId: 'L-1', lead: 'Asha Old Name', status: 'Rescheduled' }])).toBe(true)
  })

  it('empty leadId string falls back to legacy name match', () => expect(hasOpenVisit(lead, [{ leadId: '', lead: 'Asha', status: 'Scheduled' }])).toBe(true))

  it('one closed + one open visit counts as open', () => {
    expect(hasOpenVisit(lead, [{ leadId: 'L-1', status: 'Completed' }, { leadId: 'L-1', status: 'Rescheduled' }])).toBe(true)
  })

  it('no visits / only other leads gives false', () => {
    expect(hasOpenVisit(lead, [])).toBe(false)
    expect(hasOpenVisit(lead, [{ leadId: 'L-9', status: 'Scheduled' }, { lead: 'Bina', status: 'Scheduled' }])).toBe(false)
  })

  it('a lead with no name is not matched by a legacy visit that has no lead text', () => {
    expect(hasOpenVisit({ id: 'L-3' }, [{ status: 'Scheduled' }])).toBe(false)
    expect(hasOpenVisit({ id: 'L-3', name: '' }, [{ lead: '', status: 'Scheduled' }])).toBe(false)
  })

  it('legacy name match tolerates surrounding spaces and case', () => {
    expect(hasOpenVisit(lead, [{ lead: ' asha ', status: 'Scheduled' }])).toBe(true)
  })
})
