import { createElement as h, useState, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DataList } from './DataList'
import { LoadMore, useVisibleRows } from './useVisibleRows'

const make = (count: number) => Array.from({ length: count }, (_, index) => index)

// React re-runs a server render on a render-phase setState and keeps hook state, so each step is one render.
function runSteps(steps: ((list: ReturnType<typeof useVisibleRows<number>>) => void)[], rows: number[]) {
  const seen: [number, number][] = []
  const Probe = () => {
    const [step, setStep] = useState(0)
    const list = useVisibleRows(rows)
    seen[step] = [list.visible.length, list.remaining]
    if (step < steps.length) { steps[step](list); setStep(step + 1) }
    return null
  }
  renderToStaticMarkup(h(Probe))
  return seen
}

describe('useVisibleRows limits', () => {
  it.each([[0, 0, 0], [1, 1, 0], [49, 49, 0], [50, 50, 0], [51, 50, 1], [100, 50, 50], [101, 50, 51]])('%i rows: shows %i, holds back %i', (count, shown, left) => {
    expect(runSteps([], make(count))).toEqual([[shown, left]])
  })
  it('steps by 50 up to the end and never past it', () => {
    const more = (list: { more: () => void }) => list.more()
    expect(runSteps([more, more, more], make(101))).toEqual([[50, 51], [100, 1], [101, 0], [101, 0]])
  })
  it('a double click before the redraw adds two steps, not one', () => {
    expect(runSteps([list => { list.more(); list.more() }], make(400))).toEqual([[50, 350], [150, 250]])
  })
  it('keeps the order and leaves the full list untouched', () => {
    const rows = Object.freeze(make(60).reverse()) as number[]
    let visible: number[] = []
    runSteps([list => { visible = list.visible }], rows)
    expect(visible).toEqual(rows.slice(0, 50))
    expect(rows).toHaveLength(60)
  })
})

describe('LoadMore', () => {
  const props = (shown: number, remaining: number) => ({ visible: make(shown), remaining, more: vi.fn() })
  it('stays silent until used', () => {
    expect(renderToStaticMarkup(h(LoadMore, props(50, 10)))).toContain('role="status"></span>')
  })
  it('announces the new count after a click, even when the button is gone', () => {
    let step = 0
    const first = props(50, 1)
    const Probe = () => {
      const view = LoadMore(step === 0 ? first : props(51, 0)) as ReactElement
      const [, more] = view.props.children as [ReactElement, ReactElement | false]
      if (step === 0) { step = 1; ((more as ReactElement).props.children as ReactElement).props.onClick() }
      return view
    }
    const html = renderToStaticMarkup(h(Probe))
    expect(first.more).toHaveBeenCalledTimes(1)
    expect(html).toContain('Showing 51 of 51')
    expect(html).not.toContain('<button')
  })
  it('uses a real button, so Tab and Enter reach it', () => {
    expect(renderToStaticMarkup(h(LoadMore, props(50, 7)))).toMatch(/<button[^>]*type="button"[^>]*>.*Load more \(7 left\)/)
  })
})

describe('DataList states with a long list', () => {
  const base = { label: 'L', rows: make(120), columns: [{ key: 'n', header: 'N', render: (row: number) => `row-${row};` }], rowKey: String, empty: { message: 'None' } }
  const html = (extra: object) => renderToStaticMarkup(h(DataList<number>, { ...base, ...extra }))
  it.each([['loading', { loading: true }], ['error', { error: { message: 'Broken', onRetry: () => {} } }], ['empty', { rows: [] }]])('%s shows no Load more', (_name, extra) => {
    expect(html(extra)).not.toContain('Load more')
  })
  it('table and cards draw the same first 50, in the given order', () => {
    const drawn = [...html({ rows: make(120).reverse() }).matchAll(/row-(\d+);/g)].map(match => Number(match[1]))
    const first = make(120).reverse().slice(0, 50)
    expect(drawn).toEqual([...first, ...first])
  })
})
