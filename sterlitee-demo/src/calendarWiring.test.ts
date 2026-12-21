import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// App.tsx keeps schedule(), show() and the visits columns inside the module (no exports), so these checks read
// source; the Calendar column is evaluated by extracting the real show() and fmt code.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const app = read('./App.tsx')
const context = read('./crm/context.tsx')
const recordPage = read('./pages/RecordPage.tsx')
const modal = read('./crm/ScheduleModal.tsx')

const block = (source: string, start: string) => {
  const from = source.indexOf(start)
  if (from < 0) return ''
  let depth = 0
  for (let index = source.indexOf('{', from); index < source.length; index++) {
    if (source[index] === '{') depth++
    else if (source[index] === '}' && --depth === 0) return source.slice(from, index + 1)
  }
  return ''
}

describe('CrmValue (T12.9)', () => {
  it('exposes schedule(input) and staffNames', () => {
    expect(context).toMatch(/schedule: \(input: ScheduleInput\) => void/)
    expect(context).toMatch(/staffNames: string\[\]/)
    expect(app).toMatch(/\n\s+schedule,\n/)
    expect(app).toContain('staffNames: EN')
  })

  it('staffNames are the pickable directory users (Active and Invited, QA-01)', () => {
    expect(app).toMatch(/const staff: Staff\[\] = pickableStaff\(directory\.users\)/)
    expect(app).toContain('const EN = staff.map(person => person.name)')
  })
})

describe('schedule() in App (T12.9)', () => {
  const body = block(app, 'const schedule = (input: ScheduleInput) =>')
  const at = (text: string) => body.indexOf(text)

  it('builds the row with buildScheduledRow', () => {
    expect(body).toContain('buildScheduledRow(input, Date.now(), crmSettings.scheduling)')
  })

  it('notifies the error and returns before adding anything', () => {
    expect(body).toMatch(/if \('error' in built\) return notify\(built\.error\)/)
    expect(at("'error' in built")).toBeLessThan(at('.add('))
  })

  it('adds the row to the store the builder chose (visits or tasks)', () => {
    expect(body).toContain('actionsFor(built.table).add(built.row)')
  })

  it("writes a 'system' timeline note with scheduleNote only when leadId is set, after adding", () => {
    expect(body).toMatch(/if \(input\.leadId\) void createActivity\(\{ leadId: input\.leadId, kind: 'system', body: scheduleNote\(input, crmSettings\.scheduling\)/)
    expect(at('createActivity')).toBeGreaterThan(at('.add('))
  })
})

describe('Tasks wiring (T12.9)', () => {
  it('the old in-App tasks state and prompt() are gone', () => {
    expect(app).not.toMatch(/\[tasks, setTasks\]/)
    expect(app).not.toMatch(/\bprompt\(/)
  })

  it('renders the Tasks page with scoped tasks and visits', () => {
    expect(app).toMatch(/<Tasks leads=\{store\.leads\} staffNames=\{EN\} loading=\{Boolean\(recordsLoading\)\} tasks=\{scopeRows\(role, 'tasks', store\.tasks\)\} visits=\{scopeRows\(role, 'visits', store\.visits\)\}/)
  })
})

describe('Schedule entry points (T12.9)', () => {
  it('RecordPage shows Schedule only for leads when the role can create tasks or visits', () => {
    expect(recordPage).toContain("const canSchedule = config.module === 'leads' && (canCreate(role, 'tasks') || canCreate(role, 'visits'))")
    expect(recordPage).toContain('{!phoneView && canSchedule && <button className="btn" onClick={() => setScheduling(\'site_visit\')}>Schedule visit</button>}')
  })

  it.each([['RecordPage', recordPage], ['App', app]])('%s locks the assignee for ownOnly roles', (_name, source) => {
    expect(source).toContain('lockExec={role.ownOnly ? user.name : undefined}')
  })

  it('the modal disables the assignee select when locked and starts on the locked name', () => {
    // An edited task keeps its own assignee (select disabled), so the locked name follows task?.exec.
    expect(modal).toMatch(/useState\(task\?\.exec \?\? lockExec \?\? /)
    expect(modal).toMatch(/disabled=\{Boolean\(lockExec\) \|\| editing\}/)
  })

  it('opens the schedule modal after a lead is created, for roles that can schedule', () => {
    expect(app).toMatch(/if \(id === 'leads' && \(canCreate\(role, 'tasks'\) \|\| canCreate\(role, 'visits'\)\)\) setScheduling\(\{ lead: row \}\)/)
  })

  it('Cancel closes the modal without scheduling; Save closes then schedules', () => {
    expect(modal).toMatch(/<Button disabled=\{busy\} onClick=\{requestClose\}>Cancel<\/Button>/) // DS-A6: shared Button
    expect(app).toContain("onClose={() => { if (scheduling.kind) notify('No visit scheduled yet'); setScheduling(null) }}")
    expect(app).toContain('onSave={input => { setScheduling(null); schedule(input) }}')
  })
})

describe('visits Calendar column (T12.9)', () => {
  // Rebuild the table cell text from the real code: show() plus the Calendar column's fmt.
  const showSource = block(app, 'function show(c: Col, row: Row)').replace('function show(c: Col, row: Row)', 'function show(c, row)')
  const fmtSource = /\{ key: 'calSync', label: 'Calendar', w: \d+, fmt: (value => \([^\n]*?\)) \}/.exec(app)?.[1] ?? ''
  const render = (value: unknown) => {
    const build = new Function('inrShort', 'fmtDate', 'fmtDT', `${showSource}; return show`) as (...helpers: unknown[]) => (c: unknown, row: unknown) => string
    const fmt = new Function(`return ${fmtSource}`)() as (value: unknown) => string
    return build(String, String, String)({ key: 'calSync', fmt }, value === undefined ? {} : { calSync: value })
  }

  it('is a Calendar column on visits', () => {
    expect(showSource).not.toBe('')
    expect(fmtSource).not.toBe('')
  })

  it.each([['synced', 'Synced'], ['error', 'Calendar not connected'], [undefined, '—']])('calSync %j shows %j', (value, text) => {
    expect(render(value)).toBe(text)
  })

  // A freshly scheduled visit has calSync '' (pending): show() returns '—' for '' before fmt runs.
  it("calSync '' (pending) shows Pending", () => {
    expect(render('')).toBe('Pending')
  })
})
