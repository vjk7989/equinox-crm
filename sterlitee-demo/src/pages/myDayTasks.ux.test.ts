import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({}))
vi.mock('firebase/storage', () => ({}))
vi.mock('firebase/auth', () => ({}))
vi.mock('../firebase', () => ({ db: {}, storage: {}, auth: {} }))

const { MyDay } = await import('./Homes')
const { Tasks } = await import('./Tasks')
const { CrmContext } = await import('../crm/context')
const { DEFAULT_STATUSES } = await import('../crm/leadStatuses')
const { ROLES } = await import('../auth/roles')

type Row = Record<string, any>
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const homes = read('./Homes.tsx')
const adminCss = read('../styles/mobile-admin.css')

const NOW = Date.parse('2026-12-18T06:00:00Z') // 11:30 IST on 18 Dec
const TODAY = '2026-12-18'
beforeEach(() => { vi.spyOn(Date, 'now').mockReturnValue(NOW) })
afterEach(() => vi.restoreAllMocks())

const admin = ROLES.find(r => r.id === 'admin')!
const exec = ROLES.find(r => r.id !== 'admin' && r.create.includes('tasks')) ?? ROLES.find(r => r.id !== 'admin')!
const me = { ...exec, person: 'Ravi' }
const open = DEFAULT_STATUSES.find(s => !s.isFinal)!.id

const renderMyDay = (store: Record<string, Row[]>) => renderToStaticMarkup(createElement(CrmContext.Provider, { value: { statuses: DEFAULT_STATUSES } as any },
  createElement(MyDay, { store: { leads: [], visits: [], tasks: [], ...store } as any, role: me })))
const panel = (html: string, id: string) => {
  const from = html.indexOf(`id="${id}"`)
  const next = html.indexOf('class="panel"', from + 1)
  return html.slice(from, next < 0 ? undefined : next)
}

describe('B: My Day rows link to the lead', () => {
  const store = {
    visits: [
      { id: 'V1', leadId: 'L 1/a', lead: 'Asha', project: 'Regal', exec: 'Ravi', when: `${TODAY}T10:00:00`, status: 'Scheduled' },
      { id: 'V2', leadId: '', lead: 'Walk-in', project: 'Regal', exec: 'Ravi', when: `${TODAY}T11:00:00`, status: 'Scheduled' },
      { id: 'V3', lead: 'NoKey', project: 'Regal', exec: 'Ravi', when: `${TODAY}T12:00:00`, status: 'Scheduled' },
    ],
    tasks: [
      { id: 'T1', leadId: 'L2', title: 'Call back', lead: 'Bala', exec: 'Ravi', start: `${TODAY}T09:00:00`, status: 'Open' },
      { id: 'T2', title: 'Prep docs', lead: '', exec: 'Ravi', start: `${TODAY}T09:30:00`, status: 'Open' },
      { id: 'T3', leadId: 'L3', title: 'Old callback', lead: 'Chitra', exec: 'Ravi', start: '2026-12-10T09:00:00', status: 'Open' },
      { id: 'T4', leadId: undefined, title: 'Old chore', lead: '', exec: 'Ravi', start: '2026-12-11T09:00:00', status: 'Open' },
    ],
  }
  // Rendered per test: the clock is pinned in beforeEach, so rendering at collection time would use the real date.
  let html = ''
  beforeEach(() => { html = renderMyDay(store) })

  it('visit with leadId is an <a class="mem"> to #/leads/<encoded id>', () => {
    expect(panel(html, 'md-visits')).toContain('<a class="mem" href="#/leads/L%201%2Fa">')
  })
  it('visit with empty or missing leadId is a plain row', () => {
    const visits = panel(html, 'md-visits')
    expect(visits.match(/<a class="mem"/g)).toHaveLength(1)
    expect(visits.match(/<div class="mem">/g)).toHaveLength(2)
    expect(visits).not.toContain('href="#/leads/"')
  })
  it("today's task links when leadId, plain otherwise", () => {
    const tasks = panel(html, 'md-tasks')
    expect(tasks).toContain('href="#/leads/L2"')
    expect(tasks.match(/<div class="mem">/g)).toHaveLength(1)
  })
  it('overdue task links when leadId, plain when undefined', () => {
    const overdue = panel(html, 'md-overdue')
    expect(overdue).toContain('href="#/leads/L3"')
    expect(overdue).toMatch(/<div class="mem"><span class="muted">[^<]*<\/span><div><b>Old chore/)
  })
  it('never emits a link to #/leads/undefined or #/leads/null', () => {
    expect(html).not.toMatch(/#\/leads\/(undefined|null)"/)
  })
  it('empty store: empty-state text in every panel, no rows', () => {
    const empty = renderMyDay({})
    expect(empty).not.toContain('class="mem"')
    for (const text of ['No visits scheduled today.', 'No tasks today.', 'No new leads today.', 'All caught up.']) expect(empty).toContain(text)
  })
  it('new leads and overdue follow-ups still link', () => {
    const out = renderMyDay({ leads: [{ id: 'L9', name: 'Dev', exec: 'Ravi', status: open, created: `${TODAY}T05:00:00Z`, followUpDate: '2026-12-17', source: 'Web' }] })
    expect(panel(out, 'md-new')).toContain('href="#/leads/L9"')
    expect(panel(out, 'md-overdue')).toContain('href="#/leads/L9"')
  })
})

describe('B: KPI tiles jump to panels without touching the hash route', () => {
  const html = renderMyDay({})
  it('four tiles target the four panel ids, each panel id exists', () => {
    for (const id of ['md-visits', 'md-tasks', 'md-new', 'md-overdue']) {
      expect(html).toContain(`<a class="kpi" href="#${id}">`)
      expect(html).toContain(`id="${id}"`)
    }
  })
  it('jump() calls preventDefault and scrolls; location.hash is not assigned', () => {
    const jump = homes.slice(homes.indexOf('const jump ='), homes.indexOf('const leadRow'))
    expect(jump).toMatch(/event\.preventDefault\(\)/)
    expect(jump).toMatch(/scrollIntoView/)
    expect(jump).not.toMatch(/location|history/)
    expect(homes.match(/onClick=\{jump\}/g)).toHaveLength(4)
  })
  it('jump() executed: preventDefault runs and missing panel does not throw', () => {
    const body = homes.slice(homes.indexOf('const jump ='), homes.indexOf('const leadRow'))
    const code = body.replace(/^const jump = /, '').replace(/: \{ preventDefault: \(\) => void; currentTarget: HTMLAnchorElement \}/, '').replace(/!\./g, '.')
    const scroll = vi.fn()
    const document = { getElementById: (id: string) => (id === 'md-tasks' ? { scrollIntoView: scroll } : null) }
    const location = { hash: '#/my-day' }
    // eslint-disable-next-line no-new-func
    const jump = new Function('document', 'location', `return ${code}`)(document, location)
    const preventDefault = vi.fn()
    jump({ preventDefault, currentTarget: { getAttribute: () => '#md-tasks' } })
    expect(preventDefault).toHaveBeenCalledTimes(1)
    expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' })
    expect(location.hash).toBe('#/my-day')
    expect(() => jump({ preventDefault, currentTarget: { getAttribute: () => '#md-missing' } })).not.toThrow()
  })
})

describe('B: phone panel order and touch targets (mobile-admin.css)', () => {
  const phoneBlock = adminCss.slice(adminCss.lastIndexOf('@media(max-width:600px){'))
  const order = (selector: string) => Number(phoneBlock.match(new RegExp(selector.replace(/[.#]/g, m => '\\' + m) + '\\{order:(\\d+)\\}'))?.[1])
  it('Tasks, Visits, New leads, Overdue after the KPIs; Overdue first only when .late', () => {
    const values = ['.myday .kpis', '.myday #md-tasks', '.myday #md-visits', '.myday #md-new', '.myday #md-overdue'].map(order)
    expect(order('.myday.late #md-overdue')).toBe(1)
    expect(values.every(Number.isFinite)).toBe(true)
    expect([...values].sort((a, b) => a - b)).toEqual(values)
    expect(new Set(values).size).toBe(values.length)
  })
  it('grid2 is display:contents so panels become flex items of .myday', () => {
    expect(phoneBlock).toContain('.myday{display:flex;flex-direction:column}')
    expect(phoneBlock).toContain('.myday .grid2{display:contents}')
  })
  it('rows >=44px', () => expect(phoneBlock).toMatch(/\.myday \.mem\{min-height:(4[4-9]|[5-9]\d)px\}/))
  it('MyDay wrapper carries the myday class', () => expect(renderMyDay({})).toContain('class="pad myday"'))
})

const renderTasks = (opts: { tasks?: Row[]; visits?: Row[]; role?: any }) => renderToStaticMarkup(createElement(Tasks, {
  tasks: opts.tasks ?? [], visits: opts.visits ?? [], role: opts.role ?? admin, actions: { patchTask: () => undefined, patchVisit: () => undefined },
}))
const task = (id: string, extra: Row = {}): Row => ({ id, title: 'Task ' + id, kind: 'call', lead: '', exec: 'Ravi', start: `${TODAY}T09:00:00`, status: 'Open', calSync: '', ...extra })
const BANNER = "Google Calendar isn&#x27;t connected"

describe('B: Tasks calendar sync messaging', () => {
  it('no per-row "Calendar not connected" chip for error rows', () => {
    const html = renderTasks({ tasks: [task('1', { calSync: 'error' }), task('2', { calSync: 'error' })] })
    expect(html).not.toContain('Calendar not connected')
  })
  it('admin + one error row: exactly one banner', () => {
    const html = renderTasks({ tasks: [task('1', { calSync: 'error' }), task('2', { calSync: 'error' })] })
    expect(html.split(BANNER)).toHaveLength(2)
  })
  it('error on a visit (not a task) also raises the admin banner', () => {
    expect(renderTasks({ visits: [{ id: 'V1', lead: 'Asha', exec: 'Ravi', when: `${TODAY}T10:00:00`, status: 'Scheduled', calSync: 'error' }] })).toContain(BANNER)
  })
  it('non-admin never sees the banner', () => {
    expect(renderTasks({ role: me, tasks: [task('1', { calSync: 'error' })] })).not.toContain(BANNER)
  })
  it.each([[[]], [[task('1', { calSync: 'synced' })]], [[task('1', { calSync: '' })]], [[task('1', { calSync: undefined })]]])('admin, no error rows %#: no banner', tasks => {
    expect(renderTasks({ tasks })).not.toContain(BANNER)
  })
  it('banner counts rows hidden by the Open filter (Done error row still raises it)', () => {
    expect(renderTasks({ tasks: [task('1', { calSync: 'error', status: 'Done' })] })).toContain(BANNER)
  })
  it('Synced chip kept; Pending only for calSync pending, not for a calendar never connected', () => {
    const html = renderTasks({ tasks: [task('1', { calSync: 'synced' }), task('2', { calSync: 'pending' })] })
    expect(html).toContain('Synced')
    expect(html).toContain('Pending')
    expect(renderTasks({ tasks: [task('3', { calSync: '' })] })).not.toContain('Pending')
  })
})

describe('B: Tasks title links to the lead', () => {
  it('task and visit with leadId link (encoded); without leadId plain text', () => {
    const html = renderTasks({
      tasks: [task('1', { leadId: 'L/1', title: 'Linked' }), task('2', { title: 'Loose' }), task('3', { leadId: '', title: 'Blank' })],
      visits: [{ id: 'V1', leadId: 'L7', lead: 'Asha', exec: 'Ravi', when: `${TODAY}T10:00:00`, status: 'Scheduled' }],
    })
    expect(html).toContain('<span class="tt"><a href="#/leads/L%2F1">Linked</a></span>')
    expect(html).toContain('<span class="tt">Loose</span>')
    expect(html).toContain('<span class="tt">Blank</span>')
    expect(html).toContain('<span class="tt"><a href="#/leads/L7">Site visit: Asha</a></span>')
    expect(html).not.toMatch(/#\/leads\/(undefined|null)?"/)
  })
})

// WCAG relative luminance contrast.
const contrast = (a: string, b: string) => {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('B: muted text contrast on phones', () => {
  const phoneBlock = adminCss.slice(adminCss.lastIndexOf('@media(max-width:600px){'))
  it('--mut #6b6b68 is set only inside the <=600px block, excluding dark mode', () => {
    const rule = phoneBlock.match(/([^{}]+)\{--mut:(#[0-9a-f]{6})\}/i)!
    expect(rule[2].toLowerCase()).toBe('#6b6b68')
    expect(rule[1]).toContain(':not([data-mode=dark])')
    expect(rule[1]).not.toMatch(/\[data-mode=dark\](?!\))/)
    expect(adminCss.slice(0, adminCss.lastIndexOf('@media(max-width:600px){'))).not.toContain('#6b6b68')
  })
  it('#6b6b68 on white is >= 4.5:1', () => expect(contrast('#6b6b68', '#ffffff')).toBeGreaterThanOrEqual(4.5))
})
