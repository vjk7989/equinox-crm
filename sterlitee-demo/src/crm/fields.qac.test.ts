import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { CommitInput } from './fields'

// C3: CommitInput passes min/max through to date inputs (the follow-up window); number inputs keep min=1.
const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(CommitInput, { label: 'L', value: '', onCommit: () => {}, ...props } as never))

describe('CommitInput min/max', () => {
  it('date input gets min and max', () => {
    const html = render({ type: 'date', min: '2026-12-19', max: '2027-12-19' })
    expect(html).toContain('min="2026-12-19"')
    expect(html).toContain('max="2027-12-19"')
  })
  it('no min/max given: no attributes rendered', () => {
    const html = render({ type: 'date' })
    expect(html).not.toMatch(/ min=/)
    expect(html).not.toMatch(/ max=/)
  })
  it('a legacy stored date outside the window is still shown as the value', () => {
    expect(render({ type: 'date', min: '2026-12-19', max: '2027-12-19', value: '2024-01-05' })).toContain('value="2024-01-05"')
  })
  it('number input keeps min=1 and ignores a passed min', () => expect(render({ type: 'number', min: '5' })).toContain('min="1"'))
  it('error wins over warning', () => {
    const html = render({ error: 'Bad', warning: 'Dup' })
    expect(html).toContain('Bad')
    expect(html).not.toContain('Dup')
  })
  it('warning shows (muted) when there is no error', () => expect(render({ warning: 'Another lead (A) has this email' })).toContain('<em class="muted">Another lead (A) has this email</em>'))
  it('aria-invalid only with an error', () => {
    expect(render({ error: 'x' })).toContain('aria-invalid="true"')
    expect(render({})).not.toContain('aria-invalid')
  })
})
