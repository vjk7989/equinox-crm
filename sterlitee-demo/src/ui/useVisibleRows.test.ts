import { readFileSync } from 'node:fs'
import { createElement as h, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DataList } from './DataList'
import { useVisibleRows } from './useVisibleRows'

const make = (n: number) => Array.from({ length: n }, (_, i) => i)
type Step = { rows: number[]; more?: boolean }

// No DOM here. React re-runs a server render on a render-phase setState and keeps hook state, so each step is one render.
function run(steps: Step[]) {
  const seen: { shown: number; remaining: number }[] = []
  const Probe = () => {
    const [step, setStep] = useState(0)
    const list = useVisibleRows(steps[step].rows)
    seen[step] = { shown: list.visible.length, remaining: list.remaining }
    if (step < steps.length - 1) { if (steps[step].more) list.more(); setStep(step + 1) }
    return null
  }
  renderToStaticMarkup(h(Probe))
  return seen
}

describe('useVisibleRows', () => {
  it('shows exactly 50 with nothing left', () => expect(run([{ rows: make(50) }])).toEqual([{ shown: 50, remaining: 0 }]))
  it('holds back the 51st until more()', () => expect(run([{ rows: make(51), more: true }, { rows: make(51) }])).toEqual([{ shown: 50, remaining: 1 }, { shown: 51, remaining: 0 }]))
  it('keeps the expanded size on a live update', () => expect(run([{ rows: make(130), more: true }, { rows: make(130) }, { rows: make(131) }]).pop()).toEqual({ shown: 100, remaining: 31 }))
  it('never reports a negative count when the list shrinks', () => expect(run([{ rows: make(130), more: true }, { rows: make(10) }, { rows: make(130) }]).slice(1)).toEqual([{ shown: 10, remaining: 0 }, { shown: 100, remaining: 30 }]))
  it('cuts the new list after a filter change', () => expect(run([{ rows: make(130) }, { rows: make(130).filter(n => n % 2 === 0) }]).pop()).toEqual({ shown: 50, remaining: 15 }))
})

describe('DataList paging', () => {
  const render = (n: number) => renderToStaticMarkup(h(DataList<number>, { label: 'L', rows: make(n), columns: [{ key: 'n', header: 'N', render: (row: number) => `row-${row};` }], rowKey: (row: number) => String(row), empty: { message: 'None' } }))
  it('has no button at 50 rows', () => {
    expect(render(50)).not.toContain('Load more')
    expect(render(50).match(/row-49;/g)).toHaveLength(2)
  })
  it('draws 50 in table and cards at 51, with a button', () => {
    const html = render(51)
    expect(html).toContain('Load more (1 left)')
    expect(html).toContain('row-49;')
    expect(html).not.toContain('row-50;')
    expect(html).toContain('role="status"')
    expect(html).toContain('class="ds-sr-only ds-more-status" role="status"')
  })
  it('pins the hidden status so it cannot widen a horizontally scrolling board', () => {
    expect(readFileSync(new URL('./controls.css', import.meta.url), 'utf8')).toContain('.ds-more-status{left:0;top:0}')
  })
})
