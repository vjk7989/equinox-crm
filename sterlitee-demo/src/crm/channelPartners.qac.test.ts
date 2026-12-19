import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { DEFAULT_LISTS, activeItems, labelOf, sanitizeLists } from '../../functions/src/crm/listsLib'

// C4: Channel partners is an admin list; only active items are offered; legacy free text still shows;
// the Leads table City and Channel partner columns show the list label, or "–" when empty.
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const partner = (id: string, label: string, active = true) => ({ id, label, active })

describe('channelPartners list', () => {
  it('ships empty by default', () => expect(DEFAULT_LISTS.channelPartners).toEqual([]))
  it('missing in stored settings gives an empty list', () => expect(sanitizeLists({}).channelPartners).toEqual([]))
  it('keeps admin-added custom items with labels', () => {
    expect(sanitizeLists({ channelPartners: [partner('c-acme', 'Acme Realty'), partner('c-zeta', 'Zeta', false)] }).channelPartners.map(item => [item.id, item.label, item.active])).toEqual([['c-acme', 'Acme Realty', true], ['c-zeta', 'Zeta', false]])
  })
  it('drops ids that are not well-formed custom ids', () => {
    expect(sanitizeLists({ channelPartners: [partner('Acme', 'Acme'), partner('c-ok12', 'Ok')] }).channelPartners.map(item => item.id)).toEqual(['c-ok12'])
  })
  it('drops duplicates and blank labels', () => {
    expect(sanitizeLists({ channelPartners: [partner('c-acme', 'A'), partner('c-acme', 'B'), partner('c-blnk', '   ')] }).channelPartners.map(item => item.label)).toEqual(['A'])
  })
  it('non-array value gives an empty list', () => expect(sanitizeLists({ channelPartners: 'Acme' }).channelPartners).toEqual([]))
  it('activeItems offers only active partners', () => {
    const lists = sanitizeLists({ channelPartners: [partner('c-acme', 'Acme'), partner('c-zeta', 'Zeta', false), partner('c-beta', 'Beta')] })
    expect(activeItems(lists.channelPartners).map(item => item.id)).toEqual(['c-acme', 'c-beta'])
  })
  it('admin can hide every partner (no partner is forced back on)', () => {
    const lists = sanitizeLists({ channelPartners: [partner('c-acme', 'Acme', false), partner('c-zeta', 'Zeta', false)] })
    expect(activeItems(lists.channelPartners)).toEqual([])
  })
  it('labelOf falls back to the raw value for legacy free text', () => expect(labelOf([partner('c-acme', 'Acme')], 'Old Broker Co')).toBe('Old Broker Co'))
  it('labelOf shows the label of an inactive partner', () => expect(labelOf([partner('c-zeta', 'Zeta', false)], 'c-zeta')).toBe('Zeta'))
})

describe('partner select on the record page', () => {
  const page = read('../pages/RecordPage.tsx')
  it('partner field uses the channelPartners list', () => expect(page).toMatch(/partner: 'channelPartners'/))
  it('options are active items, labels cover every item', () => expect(page).toMatch(/options=\{items \? activeItems\(items\)\.map\(item => item\.id\) : field\.options\} labels=\{items \? Object\.fromEntries\(items\.map\(item => \[item\.id, item\.label\]\)\)/))
  it('a stored value not in the options (legacy text or hidden item) is kept as an extra option', () => expect(page).toMatch(/const list = options\.includes\(value\) \? options : \[isBlank\(value\) \? '' : value, \.\.\.options\]/))
})

describe('Leads table City / Channel partner columns', () => {
  const app = read('../App.tsx')
  const fmtOf = (key: string) => {
    const source = app.match(new RegExp(`\\{ key: '${key}', label: '[^']+', w: \\d+, fmt: (v => \\([^\\n]*?: '–'\\)) \\}`))?.[1] ?? ''
    return { source, run: (lists: Record<string, unknown>, value: unknown) => new Function('labelOf', 'lists', `return (${source})`)(labelOf, lists)(value) as string }
  }
  const lists = { cities: [{ id: 'Hosur', label: 'Hosur', active: true }, { id: 'c-ecity', label: 'E-City', active: true }], channelPartners: [partner('c-acme', 'Acme Realty')] }

  it('both columns are present', () => {
    expect(fmtOf('city').source).toMatch(/lists\.cities/)
    expect(fmtOf('partner').source).toMatch(/lists\.channelPartners/)
  })
  it('custom city id shows its label', () => expect(fmtOf('city').run(lists, 'c-ecity')).toBe('E-City'))
  it('partner id shows its label', () => expect(fmtOf('partner').run(lists, 'c-acme')).toBe('Acme Realty'))
  it('legacy free-text partner shows as typed', () => expect(fmtOf('partner').run(lists, 'Old Broker')).toBe('Old Broker'))
  it.each([[''], [undefined], [null]])('empty value %s shows –', value => {
    expect(fmtOf('city').run(lists, value)).toBe('–')
    expect(fmtOf('partner').run(lists, value)).toBe('–')
  })
  it('legacy "undefined"/"null" text shows –', () => {
    expect(fmtOf('city').run(lists, 'undefined')).toBe('–')
    expect(fmtOf('partner').run(lists, 'null')).toBe('–')
  })
  it('whitespace-only value shows –', () => expect(fmtOf('partner').run(lists, '   ')).toBe('–'))
})
