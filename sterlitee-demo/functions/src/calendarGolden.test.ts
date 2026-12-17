import { describe, expect, it } from 'vitest'
import { sanitizeLists } from './crm/listsLib'
import { sanitizeScheduling } from './crm/schedulingLib'
import { normaliseItems, syncHash, toEvent, type CalItem } from './calendarLib'

// Characterization of the calendar output with no settings: configurable scheduling must reproduce these exactly.
const base: CalItem = {
  ref: 'tasks:T-1', doc: 'tasks', rowId: 'T-1', kind: 'call', title: 'Call: Test Lead', leadId: 'L-1', leadName: 'Test Lead', project: 'Test Project',
  exec: 'Ravi', start: '2026-12-17T15:00', end: '', notes: 'Bring brochure', status: 'open', calSync: '',
}
const kinds = ['call', 'site_visit', 'meeting', 'task'] as const
const forKind = (kind: (typeof kinds)[number], overrides: Partial<CalItem> = {}): CalItem => ({ ...base, kind, doc: kind === 'site_visit' ? 'visits' : 'tasks', ...overrides })

describe('golden calendar output (defaults)', () => {
  it('syncHash per kind', () => {
    expect(Object.fromEntries(kinds.map(kind => [kind, syncHash(forKind(kind))]))).toMatchInlineSnapshot(`
      {
        "call": "42c07c72373c9a10de51b99db12a60dd6f00545b",
        "meeting": "04bc67fb30f5138e2d7f98e651d0dafdbfb5b8b8",
        "site_visit": "fcce474e1079ec1f1f1013d1fd4187617c9a7efe",
        "task": "999d8cd33738098729448a7afd1d774839dc4bd0",
      }
    `)
  })
  it('toEvent per kind', () => {
    expect(Object.fromEntries(kinds.map(kind => [kind, toEvent(forKind(kind, { end: kind === 'meeting' ? '2026-12-17T16:15' : '' }), '9876500001')]))).toMatchInlineSnapshot(`
      {
        "call": {
          "description": "Lead: Test Lead
      Phone: 9876500001
      Notes: Bring brochure
      CRM: https://regal-park-crm.web.app/#/leads/L-1",
          "end": {
            "dateTime": "2026-12-17T10:00:00.000Z",
            "timeZone": "Asia/Kolkata",
          },
          "extendedProperties": {
            "private": {
              "crmApp": "sterlitee",
              "crmRef": "tasks:T-1",
            },
          },
          "reminders": {
            "overrides": [
              {
                "method": "popup",
                "minutes": 10,
              },
            ],
            "useDefault": false,
          },
          "start": {
            "dateTime": "2026-12-17T09:30:00.000Z",
            "timeZone": "Asia/Kolkata",
          },
          "summary": "Call: Test Lead",
        },
        "meeting": {
          "description": "Lead: Test Lead
      Phone: 9876500001
      Notes: Bring brochure
      CRM: https://regal-park-crm.web.app/#/leads/L-1",
          "end": {
            "dateTime": "2026-12-17T10:45:00.000Z",
            "timeZone": "Asia/Kolkata",
          },
          "extendedProperties": {
            "private": {
              "crmApp": "sterlitee",
              "crmRef": "tasks:T-1",
            },
          },
          "reminders": {
            "overrides": [
              {
                "method": "popup",
                "minutes": 10,
              },
            ],
            "useDefault": false,
          },
          "start": {
            "dateTime": "2026-12-17T09:30:00.000Z",
            "timeZone": "Asia/Kolkata",
          },
          "summary": "Meeting: Test Lead",
        },
        "site_visit": {
          "description": "Lead: Test Lead
      Phone: 9876500001
      Notes: Bring brochure
      CRM: https://regal-park-crm.web.app/#/leads/L-1",
          "end": {
            "dateTime": "2026-12-17T10:30:00.000Z",
            "timeZone": "Asia/Kolkata",
          },
          "extendedProperties": {
            "private": {
              "crmApp": "sterlitee",
              "crmRef": "tasks:T-1",
            },
          },
          "location": "Test Project",
          "reminders": {
            "overrides": [
              {
                "method": "popup",
                "minutes": 60,
              },
              {
                "method": "popup",
                "minutes": 15,
              },
            ],
            "useDefault": false,
          },
          "start": {
            "dateTime": "2026-12-17T09:30:00.000Z",
            "timeZone": "Asia/Kolkata",
          },
          "summary": "Site visit: Test Lead",
        },
        "task": {
          "description": "Lead: Test Lead
      Phone: 9876500001
      Notes: Bring brochure
      CRM: https://regal-park-crm.web.app/#/leads/L-1",
          "end": {
            "dateTime": "2026-12-17T10:00:00.000Z",
            "timeZone": "Asia/Kolkata",
          },
          "extendedProperties": {
            "private": {
              "crmApp": "sterlitee",
              "crmRef": "tasks:T-1",
            },
          },
          "reminders": {
            "overrides": [
              {
                "method": "popup",
                "minutes": 10,
              },
            ],
            "useDefault": false,
          },
          "start": {
            "dateTime": "2026-12-17T09:30:00.000Z",
            "timeZone": "Asia/Kolkata",
          },
          "summary": "Task: Call: Test Lead",
        },
      }
    `)
  })
  it('an all-day task keeps its all-day times', () => {
    expect(toEvent(forKind('task', { start: '2026-12-17' }), '')).toMatchInlineSnapshot(`
      {
        "description": "Lead: Test Lead
      Notes: Bring brochure
      CRM: https://regal-park-crm.web.app/#/leads/L-1",
        "end": {
          "date": "2026-12-18",
        },
        "extendedProperties": {
          "private": {
            "crmApp": "sterlitee",
            "crmRef": "tasks:T-1",
          },
        },
        "reminders": {
          "overrides": [
            {
              "method": "popup",
              "minutes": 10,
            },
          ],
          "useDefault": false,
        },
        "start": {
          "date": "2026-12-17",
        },
        "summary": "Task: Call: Test Lead",
      }
    `)
  })
  it('visit statuses map as before', () => {
    const rows = ['Scheduled', 'Rescheduled', 'Completed', 'No-show', 'Cancelled'].map((status, index) => ({ id: `V-${index}`, lead: 'Test Lead', when: '2026-12-17T15:00', project: 'P', exec: 'Ravi', status }))
    expect(normaliseItems({ visits: { doc: { added: rows } } }).map(entry => entry.status)).toMatchInlineSnapshot(`
      [
        "open",
        "open",
        "done",
        "done",
        "cancelled",
      ]
    `)
  })
  it('default settings objects reproduce the built-in output exactly', () => {
    const visitStates = Object.fromEntries(sanitizeLists(undefined).visitStatuses.map(entry => [entry.id, { state: entry.state, removeEvent: entry.removeEvent }]))
    const rows = ['Scheduled', 'Rescheduled', 'Completed', 'No-show', 'Cancelled'].map((status, index) => ({ id: `V-${index}`, lead: 'Test Lead', when: '2026-12-17T15:00', project: 'P', exec: 'Ravi', status }))
    expect(normaliseItems({ visits: { doc: { added: rows } } }, visitStates)).toEqual(normaliseItems({ visits: { doc: { added: rows } } }))
    const scheduling = sanitizeScheduling({})
    for (const kind of kinds) {
      expect(syncHash(forKind(kind), scheduling)).toBe(syncHash(forKind(kind)))
      expect(toEvent(forKind(kind), '9', scheduling)).toEqual(toEvent(forKind(kind), '9'))
    }
  })
  it('a changed reminder or label changes the hash and the event', () => {
    const scheduling = sanitizeScheduling({ kinds: { call: { label: 'Phone call', reminders: [5, 1] } } })
    expect(syncHash(forKind('call'), scheduling)).not.toBe(syncHash(forKind('call')))
    expect(toEvent(forKind('call'), '', scheduling).summary).toBe('Phone call: Test Lead')
    expect(toEvent(forKind('call'), '', scheduling).reminders.overrides.map(item => item.minutes)).toEqual([5, 1])
  })
})
