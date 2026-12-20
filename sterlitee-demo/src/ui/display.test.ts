import { readFileSync } from 'node:fs'
import { createElement as h } from 'react'
import { renderToStaticMarkup as render } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Badge } from './Badge'
import { Chip } from './Chip'
import { DataList } from './DataList'
import { Panel } from './Panel'
import { StatTile } from './StatTile'

const css = readFileSync(new URL('./display.css', import.meta.url), 'utf8')

describe('Badge and Chip', () => {
  it('renders each tone as a square chip with a dot', () => {
    for (const tone of ['good', 'warn', 'bad', 'info', 'mute'] as const) {
      expect(render(h(Badge, { tone, children: 'x' }))).toBe(`<span class="chip chip-${tone}"><i aria-hidden="true"></i>x</span>`)
      expect(css).toContain(`.chip-${tone}{background:var(--${tone}-bg);color:var(--${tone})}`)
    }
  })
  it('Chip keeps its class output', () => expect(render(h(Chip, { v: 'Paid' }))).toBe('<span class="chip c-green"><i aria-hidden="true"></i>Paid</span>'))
})

describe('Panel', () => {
  it('has an h3 title and right-hand actions', () => {
    const html = render(h(Panel, { title: 'Dues', actions: h('button', null, 'Add'), children: 'body' }))
    expect(html).toContain('<h3>Dues</h3>')
    expect(html).toContain('<div class="panel-actions"><button>Add</button></div>')
  })
})

describe('StatTile', () => {
  it('is focusable when it has href or onClick, plain otherwise', () => {
    expect(render(h(StatTile, { label: 'a', value: '1', href: '#x' }))).toMatch(/^<a class="stat-tile stat-act" href="#x">/)
    expect(render(h(StatTile, { label: 'a', value: '1', onClick: () => {} }))).toMatch(/^<button type="button" class="stat-tile stat-act"/)
    expect(render(h(StatTile, { label: 'a', value: '1' }))).toMatch(/^<div class="stat-tile">/)
  })
  it('keeps long values whole, two per row at 360px, 44px when actionable', () => {
    expect(css).toContain('overflow-wrap:anywhere')
    expect(css).toContain('@media(max-width:600px){.stat-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}')
    expect(css).toMatch(/\.stat-act\{[^}]*min-height:var\(--h-touch\)/)
    expect(render(h(StatTile, { label: 'Revenue', value: '₹4,29,32,480' }))).toContain('₹4,29,32,480')
  })
})

describe('DataList', () => {
  const List = DataList<{ n: string }>
  const columns = [{ key: 'n', header: 'Name', render: (r: { n: string }) => r.n, sortable: true }, { key: 'c', header: 'City', render: () => 'Hyd' }]
  const base = { rows: [{ n: 'Asha' }], columns, rowKey: (r: { n: string }) => r.n, empty: { message: 'Nothing here' } }
  it('renders table and cards, switched by breakpoint', () => {
    const html = render(h(List, { ...base, label: 'L' }))
    expect(html).toContain('<table class="tbl" aria-label="L">')
    expect(html).toContain('dl-narrow')
    expect(css).toContain('@media(max-width:600px){.dl-wide{display:none}.dl-narrow{display:block}')
  })
  it('shows loading, error and empty states from props', () => {
    expect(render(h(List, { ...base, label: 'L', loading: true }))).toContain('aria-busy="true"')
    expect(render(h(List, { ...base, label: 'L', error: { message: 'Boom', onRetry: () => {} } }))).toContain('Boom')
    expect(render(h(List, { ...base, label: 'L', rows: [] }))).toContain('Nothing here')
  })
  it('makes rows focusable only with onOpen', () => {
    expect(render(h(List, { ...base, label: 'L' }))).not.toContain('tabindex')
    expect(render(h(List, { ...base, label: 'L', onOpen: () => {} }))).toContain('tabindex="0"')
  })
  it('exposes aria-sort on sortable headers', () => {
    expect(render(h(List, { ...base, label: 'L', sort: { key: 'n', dir: 'desc' }, onSort: () => {} }))).toContain('aria-sort="descending"')
    expect(render(h(List, { ...base, label: 'L', onSort: () => {} }))).toContain('aria-sort="none"')
    expect(render(h(List, { ...base, label: 'L' }))).not.toContain('aria-sort="ascending"')
  })
})
