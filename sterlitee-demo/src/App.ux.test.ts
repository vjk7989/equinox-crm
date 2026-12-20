import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { istDate } from './pages/myDay'
import { DEFAULT_LISTS, idsWhere } from '../functions/src/crm/listsLib'
import { CommitInput } from './crm/fields'

// App.tsx keeps the phone-card, visit-sort, tab-bar and NewModal logic inline; these tests extract the shipped
// expressions from source and evaluate them, so the real code (not a copy) is exercised.
type Row = Record<string, any>
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const app = read('./App.tsx')
const between = (source: string, start: string, end: string) => {
  const from = source.indexOf(start)
  expect(from, `missing: ${start}`).toBeGreaterThanOrEqual(0)
  return source.slice(from, source.indexOf(end, from + start.length))
}
const dayIstSrc = between(app, 'const dayIst = ', '\n').replace('const dayIst = ', '').replace('(v: unknown)', '(v)')
// eslint-disable-next-line no-new-func
const dayIst = new Function('istDate', `return ${dayIstSrc}`)(istDate) as (v: unknown) => string

afterEach(() => vi.restoreAllMocks())

describe('C: phone card overdue follow-up (IST day boundary)', () => {
  const cond = between(app, "c.key === 'followUpDate' && ", ' ? <span key={c.key} className="rc-over">')
  // eslint-disable-next-line no-new-func
  const isOverdue = (value: unknown, today: string) => new Function('c', 'r', 'dayIst', 'istToday', `return ${cond}`)({ key: 'followUpDate' }, { followUpDate: value }, dayIst, () => today) as boolean
  const TODAY = '2026-12-18'

  it('yesterday (date-only) is overdue', () => expect(isOverdue('2026-12-17', TODAY)).toBe(true))
  it('today and tomorrow are not overdue', () => {
    expect(isOverdue('2026-12-18', TODAY)).toBe(false)
    expect(isOverdue('2026-12-19', TODAY)).toBe(false)
  })
  it('18:29:59Z on the 17th is still 17 Dec IST (overdue); 18:30Z is 18 Dec IST (not overdue)', () => {
    expect(isOverdue('2026-12-17T18:29:59Z', TODAY)).toBe(true)
    expect(isOverdue('2026-12-17T18:30:00Z', TODAY)).toBe(false)
  })
  it('+05:30 offset midnight of today is not overdue', () => expect(isOverdue('2026-12-18T00:00:00+05:30', TODAY)).toBe(false))
  it.each([[''], [undefined], [null], ['not a date'], [0]])('blank/invalid %j is never overdue', value => expect(isOverdue(value, TODAY)).toBe(false))
  it('overdue card gets rc-over and "Overdue" text', () => {
    expect(app).toMatch(/className="rc-over">\{c\.label\} \{show\(c, r\)\} · Overdue<\/span>/)
  })
})

describe('C: phone visit list ordering', () => {
  const block = between(app, "if (!sort && phone && cfg.id === 'visits') {", '\n    }')
  const body = block.slice(block.indexOf('{') + 1).replace('(r: Row)', '(r)')
  const visitStatuses = DEFAULT_LISTS.visitStatuses
  const openId = visitStatuses.find(s => s.state === 'open')!.id
  const doneId = visitStatuses.find(s => s.state !== 'open')!.id
  // eslint-disable-next-line no-new-func
  const run = (out: Row[], today: string) => new Function('out', 'istToday', 'idsWhere', 'lists', 'dayIst', `${body}\nreturn out`)(out, () => today, idsWhere, { visitStatuses }, dayIst) as Row[]
  const TODAY = '2026-12-18'

  it('upcoming open visits first, soonest-first; finished/past after, newest-first', () => {
    const rows = [
      { id: 'past-open', status: openId, when: '2026-12-10T10:00:00Z' },
      { id: 'done-future', status: doneId, when: '2026-12-25T10:00:00Z' },
      { id: 'later', status: openId, when: '2026-12-20T10:00:00Z' },
      { id: 'soon', status: openId, when: '2026-12-18T04:00:00Z' },
      { id: 'done-old', status: doneId, when: '2026-12-01T10:00:00Z' },
    ]
    expect(run(rows, TODAY).map(r => r.id)).toEqual(['soon', 'later', 'done-future', 'past-open', 'done-old'])
  })
  it('a visit earlier today (IST) is still upcoming; 17 Dec 18:29Z (= 23:59 IST 17th) is past', () => {
    const rows = [{ id: 'y', status: openId, when: '2026-12-17T18:29:00Z' }, { id: 't', status: openId, when: '2026-12-17T18:30:00Z' }]
    expect(run(rows, TODAY).map(r => r.id)).toEqual(['t', 'y'])
  })
  it('blank/invalid dates are not upcoming and keep their place', () => {
    const rows = [{ id: 'blank', status: openId, when: '' }, { id: 'bad', status: openId, when: 'x' }, { id: 'ok', status: openId, when: '2026-12-19T10:00:00Z' }]
    expect(run(rows, TODAY).map(r => r.id)).toEqual(['ok', 'blank', 'bad'])
  })
  it('empty list stays empty and input array is not mutated', () => {
    expect(run([], TODAY)).toEqual([])
    const rows = [{ id: 'b', status: openId, when: '2026-12-20' }, { id: 'a', status: openId, when: '2026-12-19' }]
    const copy = [...rows]
    run(rows, TODAY)
    expect(rows).toEqual(copy)
  })
  it('only when no explicit sort, only on phones, only for visits (desktop unchanged)', () => {
    expect(block.startsWith("if (!sort && phone && cfg.id === 'visits')")).toBe(true)
    expect(app.indexOf("if (!sort && phone && cfg.id === 'visits')")).toBeGreaterThan(app.indexOf('if (sort) out = [...out].sort('))
    expect(app).toMatch(/\}, \[viewRows, q, status, sort, cfg, statuses, phone, lists\.visitStatuses, filterDefs, customFilter\]\)/)
  })
})

describe('C: tab bar highlights only More while the menu is open', () => {
  const nav = between(app, '<nav className="tabbar">', '</nav>')
  const tabExpr = nav.match(/className=\{(!navOpen && pageBase === n\.id \? 'on' : '')\}/)?.[1]
  const moreExpr = nav.match(/<button className=\{(navOpen [^}]*)\}/)?.[1]
  // eslint-disable-next-line no-new-func
  const ev = (expr: string, navOpen: boolean, pageBase: string, id = 'leads') => new Function('navOpen', 'pageBase', 'n', 'tabIds', `return ${expr}`)(navOpen, pageBase, { id }, ['leads', 'tasks']) as string
  it('menu open: current tab is not active, More is', () => {
    expect(ev(tabExpr!, true, 'leads')).toBe('')
    expect(ev(moreExpr!, true, 'leads')).toBe('on')
  })
  it('menu closed on a tab page: tab active, More not', () => {
    expect(ev(tabExpr!, false, 'leads')).toBe('on')
    expect(ev(moreExpr!, false, 'leads')).toBe('')
  })
  it('menu closed on a non-tab page: More active, no tab', () => {
    expect(ev(tabExpr!, false, 'settings')).toBe('')
    expect(ev(moreExpr!, false, 'settings')).toBe('on')
  })
})

describe('C: new-record inputs get mobile keyboards', () => {
  const input = between(app, ': <input {...control(f.key)} type={f.key === \'phone\'', ' />}')
  const attr = (name: string) => {
    const from = input.indexOf(` ${name}={`) + name.length + 3
    let depth = 1, index = from
    for (; depth && index < input.length; index++) { if (input[index] === '{') depth++; else if (input[index] === '}') depth-- }
    return input.slice(from, index - 1)
  }
  const INPUT_TYPES = { number: 'number', date: 'date', datetime: 'datetime-local', text: 'text' }
  // eslint-disable-next-line no-new-func
  const ev = (expr: string, f: Row, cfgId = 'leads') => new Function('f', 'cfg', 'INPUT_TYPES', `return ${expr}`)(f, { id: cfgId }, INPUT_TYPES)
  it('phone: type=tel, inputMode=tel (any module)', () => {
    expect(ev(attr('type'), { key: 'phone' })).toBe('tel')
    expect(ev(attr('inputMode'), { key: 'phone' }, 'visits')).toBe('tel')
  })
  it('email: type=email, autoCapitalize=off, autoCorrect=off', () => {
    expect(ev(attr('type'), { key: 'email' })).toBe('email')
    expect(ev(attr('autoCapitalize'), { key: 'email' })).toBe('off')
    expect(ev(attr('autoCorrect'), { key: 'email' })).toBe('off')
  })
  it.each(['name', 'customer', 'lead'])('%s: autoCapitalize=words', key => expect(ev(attr('autoCapitalize'), { key })).toBe('words'))
  it('other fields keep INPUT_TYPES and no autoCapitalize override', () => {
    const typeExpr = attr('type')
    expect(ev(typeExpr, { key: 'budget', type: 'number' })).toBe('number')
    expect(ev(typeExpr, { key: 'when', type: 'datetime' })).toBe('datetime-local')
    expect(ev(typeExpr, { key: 'notes' })).toBe('text')
    expect(ev(attr('autoCapitalize'), { key: 'notes' })).toBeUndefined()
  })
  it('enterKeyHint="next" on every new-record input', () => expect(input).toContain('enterKeyHint="next"'))
  it('validation unchanged: phone digitsOnly/phoneLength and phoneProblem still wired', () => {
    expect(attr('maxLength')).toBe("f.key === 'phone' && cfg.id === 'leads' ? validation.phoneLength : f.type === 'text' || !f.type ? 120 : undefined")
    expect(attr('onChange')).toContain("f.key === 'phone' && cfg.id === 'leads' ? digitsOnly(e.target.value, validation.phoneLength)")
    expect(app).toContain("phoneProblem(String(v.phone), validation.phoneLength)")
  })
})

describe('C: CommitInput (detail fields) mobile hints', () => {
  const render = (type?: string) => renderToStaticMarkup(createElement(CommitInput, { value: '', label: 'X', onCommit: () => undefined, ...(type ? { type } : {}) }))
  it('email: autocapitalize/autocorrect off, enterkeyhint next', () => {
    const html = render('email')
    expect(html).toContain('autoCapitalize="off"')
    expect(html).toContain('autoCorrect="off"')
    expect(html).toContain('enterKeyHint="next"')
  })
  it('text default: no autocapitalize override', () => {
    const html = render()
    expect(html).not.toContain('autoCapitalize')
    expect(html).toContain('enterKeyHint="next"')
  })
})
