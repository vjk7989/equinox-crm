import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { SettingsPage } from './SettingsPage'

const read = (name: string) => readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')

// AdminConsole/CrmSettingsPage need Firebase-backed hooks, so their markup is checked at source level.
describe('AC2: every table in Homes, AccessModals and Templates sits in a scroll wrapper', () => {
  const EXPECTED = { 'Homes.tsx': 3, 'AccessModals.tsx': 1, 'Templates.tsx': 3 }
  it.each(Object.entries(EXPECTED))('%s: each <table> opens right inside a .scroll/.tbl-wrap div', (file, count) => {
    const source = read(file)
    const tables = [...source.matchAll(/<table\b/g)]
    expect(tables).toHaveLength(count)
    for (const match of tables) {
      const before = source.slice(0, match.index).trimEnd()
      expect(before, `${file} @${match.index}`).toMatch(/<div className="(scroll|tbl-wrap)">$/)
    }
  })
  it('no file renders a bare table under a div with extra classes or inline overflow styles instead', () => {
    for (const file of Object.keys(EXPECTED)) expect(read(file), file).not.toMatch(/style=\{\{[^}]*overflow/)
  })
})

describe('AC1: Users table Actions cell carries td-acts', () => {
  const source = read('Homes.tsx')
  const usersTable = source.slice(source.indexOf('<th>Last sign-in</th>'), source.indexOf('</table>'))
  it('the users table has exactly one td-acts cell, holding the role select and action buttons', () => {
    expect(usersTable).toContain('<th>Last sign-in</th>')
    expect(usersTable.match(/<td className="td-acts">/g)).toHaveLength(1)
    const cell = usersTable.slice(usersTable.indexOf('<td className="td-acts">'))
    expect(cell).toMatch(/^<td className="td-acts"><div className="acts">/)
    for (const control of ['<select', 'Reset password', 'Offboard', 'aria-label={`Delete']) expect(cell).toContain(control)
  })
  it('the actions cell has no inline width/overflow style that would re-clip it', () => {
    expect(usersTable).not.toMatch(/td-acts"[^>]*style=/)
  })
})

describe('AC3: CRM settings content scrolls inside .pad', () => {
  it('CrmSettingsPage renders .cset directly inside .pad and closes both', () => {
    const source = read('CrmSettings.tsx')
    const body = source.slice(source.indexOf('export function CrmSettingsPage'))
    expect(body).toMatch(/return \(\s*<div className="pad"><div className="cset">/)
    expect(body).toMatch(/<\/div><\/div>\s*\)/)
  })
})

describe('AC3: SettingsPage tab strip markup', () => {
  const tabs = [{ id: 'users', label: 'Users & roles' }, { id: 'rates', label: 'Rates' }, { id: 'templates', label: 'Templates' }]
  const render = (active: string, list = tabs) => renderToStaticMarkup(createElement(SettingsPage, { tabs: list, active, onTab: () => undefined, children: createElement('div', { className: 'pad' }, 'body') }))
  const strip = (html: string) => /<div[^>]*role="tablist"[^>]*>/.exec(html)?.[0] ?? ''

  it('uses the shared ds-tabs class, role=tablist and an aria-label, with no inline style', () => {
    const tag = strip(render('users'))
    expect(tag).toMatch(/class="ds-tabs"/)
    expect(tag).toMatch(/aria-label="Settings"/)
    expect(tag).not.toMatch(/style=/)
  })
  it('tab buttons have no inline styles and exactly one is aria-selected', () => {
    const html = render('templates')
    const buttons = html.match(/<button[^>]*role="tab"[^>]*>/g) ?? []
    expect(buttons).toHaveLength(3)
    for (const button of buttons) expect(button).not.toMatch(/style=/)
    expect(html.match(/aria-selected="true"/g)).toHaveLength(1)
    expect(html).toMatch(/aria-selected="true"[^>]*class="on"[^>]*>Templates</)
  })
  it('single tab and empty tab list still render the tablist strip', () => {
    expect(render('users', [tabs[0]])).toMatch(/aria-selected="true"/)
    expect(strip(render('', []))).toMatch(/class="ds-tabs"/)
  })
  it('children render after the strip, outside it', () => {
    const html = render('users')
    expect(html.indexOf('class="pad"')).toBeGreaterThan(html.indexOf('role="tablist"'))
    expect(html).toMatch(/<\/div><div class="pad">body<\/div>$/)
  })
})
