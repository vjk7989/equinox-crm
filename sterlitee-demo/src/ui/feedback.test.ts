import { describe, expect, it } from 'vitest'
import { createElement as h } from 'react'
import { renderToStaticMarkup as html } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import { Banner } from './Banner'
import { LoadError } from './LoadError'
import { EmptyState } from './EmptyState'
import { SkeletonRows, SkeletonCards } from './Skeleton'

const css = readFileSync(new URL('./feedback.css', import.meta.url), 'utf8')

describe('feedback components', () => {
  it('bad banner is an alert, other tones are status', () => {
    expect(html(h(Banner, { tone: 'bad', children: 'Down' }))).toContain('role="alert"')
    const warn = html(h(Banner, { tone: 'warn', children: 'Careful' }))
    expect(warn).toContain('role="status"')
    expect(warn).toContain('banner-warn')
  })
  it('banner renders its action button', () => {
    expect(html(h(Banner, { tone: 'info', action: { label: 'Fix', onClick: () => {} }, children: 'x' }))).toContain('>Fix</button>')
  })
  it('LoadError is an alert with Retry and no inline style', () => {
    const out = html(h(LoadError, { message: 'Failed', onRetry: () => {} }))
    expect(out).toContain('role="alert"')
    expect(out).toContain('Retry')
    expect(out).not.toContain('style=')
    expect(out).not.toContain('login-err')
  })
  it('EmptyState shows action only when given', () => {
    expect(html(h(EmptyState, { message: 'None' }))).not.toContain('<button')
    expect(html(h(EmptyState, { message: 'None', action: { label: 'Add', onClick: () => {} } }))).toContain('>Add</button>')
  })
  it('skeletons are busy regions with no inline style or style tag', () => {
    const out = html(h('div', null, h(SkeletonRows, { rows: 2 }), h(SkeletonCards, { cards: 2, label: 'Cards' })))
    expect(out.match(/aria-busy="true"/g)).toHaveLength(2)
    expect(out).not.toMatch(/style=|<style/)
  })
  it('css has all four tones, 44px touch targets and reduced-motion stop', () => {
    for (const tone of ['info', 'warn', 'good', 'bad']) expect(css).toContain(`.banner-${tone}{`)
    expect(css).toMatch(/pointer:coarse\)\{[^}]*min-height:var\(--h-touch\)/)
    expect(css).toMatch(/prefers-reduced-motion:reduce\)\{\.sk-bar\{animation:none/)
  })
})
