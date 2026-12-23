import { describe, expect, it } from 'vitest'
import { ROLES, type PageId } from '../auth/roles'
import { buildInterviewTask, checkInterview, interviewSaved, interviewTaskWrite, interviewTitle, offerState, type InterviewInput } from './interviews'

const NOW = Date.parse('2026-12-17T04:00:00.000Z')
const INPUT: InterviewInput = { round: 'Technical round', start: '2026-12-18T05:00:00.000Z', minutes: 45, interviewerName: 'Priya', crmName: 'Priya' }
const SHOW = { interviews: { addToCalendar: true, showPosition: true } }
const HIDE = { interviews: { addToCalendar: true, showPosition: false } }

describe('interviewTitle', () => {
  it('with position: "Interview with Asha Rao (Sales Executive, Technical round)"', () => {
    expect(interviewTitle(' Asha Rao ', ' Sales Executive ', ' Technical round ', true)).toBe('Interview with Asha Rao (Sales Executive, Technical round)')
  })

  it('position hidden by policy: only the round', () => {
    expect(interviewTitle('Asha Rao', 'Sales Executive', 'Technical round', false)).toBe('Interview with Asha Rao (Technical round)')
  })

  it('blank position: only the round', () => {
    expect(interviewTitle('Asha Rao', '  ', 'HR round', true)).toBe('Interview with Asha Rao (HR round)')
  })

  it('no position and no round: no brackets', () => {
    expect(interviewTitle('Asha Rao', '', '', true)).toBe('Interview with Asha Rao')
  })

  it('clipped to 120 characters', () => {
    expect(interviewTitle('A'.repeat(200), 'P', 'R', true)).toHaveLength(120)
  })
})

describe('checkInterview', () => {
  it('a valid slot returns the end time', () => {
    expect(checkInterview(INPUT, NOW)).toEqual({ ok: true, end: '2026-12-18T05:45:00.000Z' })
  })

  it('a missing or unparseable time is rejected', () => {
    expect(checkInterview({ ...INPUT, start: '' }, NOW)).toEqual({ ok: false, error: 'Choose a date and time' })
    expect(checkInterview({ ...INPUT, start: 'tomorrow' }, NOW)).toEqual({ ok: false, error: 'Choose a date and time' })
  })

  it('up to one hour in the past is allowed (recording a just-held interview); more is rejected', () => {
    expect(checkInterview({ ...INPUT, start: new Date(NOW - 3600000).toISOString() }, NOW).ok).toBe(true)
    expect(checkInterview({ ...INPUT, start: new Date(NOW - 3600001).toISOString() }, NOW)).toEqual({ ok: false, error: 'The interview time is in the past' })
  })

  it('a round and a CRM interviewer are required', () => {
    expect(checkInterview({ ...INPUT, round: '  ' }, NOW).ok).toBe(false)
    expect(checkInterview({ ...INPUT, crmName: '' }, NOW)).toEqual({ ok: false, error: 'The interviewer needs a CRM user so the interview reaches their calendar' })
  })

  it.each([[5, true], [480, true], [4, false], [481, false], [30.5, false], [Number.NaN, false]])('%p minutes -> ok=%p', (minutes, ok) => {
    expect(checkInterview({ ...INPUT, minutes }, NOW).ok).toBe(ok)
  })
})

describe('buildInterviewTask', () => {
  it('builds a meeting task for the interviewer with the title only', () => {
    expect(buildInterviewTask({ name: 'Asha Rao', position: 'Sales Executive' }, INPUT, SHOW, NOW)).toEqual({
      id: `T-${NOW}`, title: 'Interview with Asha Rao (Sales Executive, Technical round)', kind: 'meeting', leadId: '', lead: '', exec: 'Priya',
      start: '2026-12-18T05:00:00.000Z', end: '2026-12-18T05:45:00.000Z', status: 'Open', notes: '', calSync: '',
    })
  })

  it('no phone, email or resume reaches the task row even if the candidate record has them', () => {
    const candidate = { name: 'Asha Rao', position: 'Sales Executive', phone: '+91 98450 12345', email: 'asha@gmail.com', resumeUrl: 'gs://cv.pdf' }
    const task = buildInterviewTask(candidate, INPUT, SHOW, NOW)
    const text = JSON.stringify(task)
    expect(text).not.toContain('98450')
    expect(text).not.toContain('asha@gmail.com')
    expect(text).not.toContain('cv.pdf')
    expect(Object.keys(task).sort()).toEqual(['calSync', 'end', 'exec', 'id', 'kind', 'lead', 'leadId', 'notes', 'start', 'status', 'title'])
  })

  it('the position is hidden when the policy says so', () => {
    const task = buildInterviewTask({ name: 'Asha Rao', position: 'Sales Executive' }, INPUT, HIDE, NOW) as Record<string, string>
    expect(task.title).toBe('Interview with Asha Rao (Technical round)')
  })

  it('an invalid slot returns the error instead of a task', () => {
    expect(buildInterviewTask({ name: 'A', position: '' }, { ...INPUT, minutes: 0 }, SHOW, NOW)).toEqual({ error: 'Duration must be 5 to 480 minutes' })
  })
})

describe('offerState', () => {
  it.each([
    [undefined, 'none'],
    [{}, 'none'],
    [{ status: 'sent', respondBy: '2026-12-20' }, 'sent'],
    [{ status: 'sent', respondBy: '2026-12-17' }, 'sent'],
    [{ status: 'sent', respondBy: '2026-12-16' }, 'expired'],
    [{ status: 'sent' }, 'sent'],
    [{ status: 'accepted', respondBy: '2026-12-01' }, 'accepted'],
    [{ status: 'declined' }, 'declined'],
    [{ status: 'withdrawn' }, 'none'],
  ])('%j on 2026-12-17 -> %s', (offer, state) => {
    expect(offerState(offer, '2026-12-17')).toBe(state)
  })
})

describe('interviewTaskWrite', () => {
  const built = buildInterviewTask({ name: 'Asha Rao', position: 'Sales Executive' }, INPUT, HIDE, NOW) as Record<string, string | number>

  it('gives the task to the interviewer by sign-in address, with the same text', () => {
    expect(interviewTaskWrite(built, [{ name: 'Priya', email: 'Priya@sterlitee.com' }], 'Hr@sterlitee.com')).toEqual({
      docId: built.id,
      fields: { title: 'Interview with Asha Rao (Technical round)', kind: 'meeting', leadId: '', lead: '', exec: 'Priya', execEmail: 'priya@sterlitee.com', teamEmails: ['priya@sterlitee.com'], updatedBy: 'hr@sterlitee.com', start: INPUT.start, end: '2026-12-18T05:45:00.000Z', status: 'Open', notes: '', calSync: '' },
    })
  })

  it('writes nothing for an interviewer with no sign-in', () => {
    expect(interviewTaskWrite(built, [{ name: 'Kiran', email: 'kiran@sterlitee.com' }], 'hr@sterlitee.com')).toBeNull()
  })
})

describe('interviewSaved', () => {
  it('asks to tell an interviewer whose role has no Tasks or My Day page', () => {
    const custom = (id: string, view: PageId[]) => ({ id, label: id, person: '', email: '', description: '', home: view[0], view, create: [], ownOnly: false, builtIn: false })
    const roles = [...ROLES, custom('panel', ['hr-recruitment']), custom('site', ['tasks'])]
    const say = (roleId: string) => interviewSaved('Priya', 'priya@sterlitee.com', { roles, users: [{ name: 'Priya', email: 'Priya@sterlitee.com', roleId, status: 'Active', builtIn: false }] })
    for (const roleId of ['admin', 'manager', 'executive', 'site']) expect(say(roleId), roleId).toBe("Interview scheduled and added to the interviewer's calendar")
    for (const roleId of ['hr', 'accounts', 'panel']) expect(say(roleId), roleId).toBe('Interview saved. Priya has no task list in the CRM, so please tell them yourself.')
  })
})
