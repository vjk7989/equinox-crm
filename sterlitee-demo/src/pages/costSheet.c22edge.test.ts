import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, functions: {}, storage: {} }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), onSnapshot: vi.fn(), query: vi.fn(), where: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn() }))

const { CostSheetVersionList } = await import('../crm/CostSheetVersions')
const row = (version: number, issuedAt = Date.UTC(2026, 11, version % 28 + 1)) => ({ id: `u_v${version}`, version, issuedAt, issuedBy: 'a@x.com', pdfPath: `cost-sheets/u/v${version}.pdf` })
const order = (html: string) => [...html.matchAll(/<td>v(\d+)<\/td>/g)].map(match => Number(match[1]))

describe('C2.2 version list edges', () => {
  it('v10 sorts above v9 and v2, not after v1', () => {
    const html = renderToStaticMarkup(createElement(CostSheetVersionList, { onOpen: () => undefined, versions: [1, 10, 2, 9, 11, 100].map(version => row(version)) }))
    expect(order(html)).toEqual([100, 11, 10, 9, 2, 1])
  })
  it('one download button per version, also for long lists', () => {
    const html = renderToStaticMarkup(createElement(CostSheetVersionList, { onOpen: () => undefined, versions: Array.from({ length: 25 }, (_, index) => row(index + 1)) }))
    expect(html.match(/Download PDF/g)).toHaveLength(25)
    expect(order(html)[0]).toBe(25)
  })
  it('a version with a bad issue time renders with an empty date instead of throwing', () => {
    expect(() => renderToStaticMarkup(createElement(CostSheetVersionList, { onOpen: () => undefined, versions: [row(1, Number.NaN), row(2, 8.64e15 + 1)] }))).not.toThrow()
  })
  it('does not reorder the caller\'s array', () => {
    const versions = [row(1), row(10)]
    renderToStaticMarkup(createElement(CostSheetVersionList, { onOpen: () => undefined, versions }))
    expect(versions.map(item => item.version)).toEqual([1, 10])
  })
})
