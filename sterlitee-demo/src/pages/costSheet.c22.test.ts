import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../firebase', () => ({ db: {}, functions: {}, storage: {} }))
vi.mock('firebase/firestore', () => ({ collection: vi.fn(), onSnapshot: vi.fn(), query: vi.fn(), where: vi.fn() }))
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn() }))
vi.mock('firebase/storage', () => ({ getDownloadURL: vi.fn(), ref: vi.fn() }))

const { CostSheetVersionList, CostSheetVersions } = await import('../crm/CostSheetVersions')

describe('C2.2 issued cost sheets', () => {
  it('lists versions newest first with a download button each', () => {
    const html = renderToStaticMarkup(createElement(CostSheetVersionList, { onOpen: () => undefined, versions: [
      { id: 'u_v1', version: 1, issuedAt: Date.UTC(2026, 11, 1), issuedBy: 'a@x.com', pdfPath: 'cost-sheets/u/v1.pdf' },
      { id: 'u_v2', version: 2, issuedAt: Date.UTC(2026, 11, 9), issuedBy: 'a@x.com', issuedByName: '<b>Asha</b>', pdfPath: 'cost-sheets/u/v2.pdf' },
    ] }))
    expect(html.indexOf('v2')).toBeLessThan(html.indexOf('v1'))
    expect(html.match(/Download PDF/g)).toHaveLength(2)
    expect(html).toContain('2026-12-09')
    expect(html).toContain('&lt;b&gt;Asha')
  })
  it('says so when nothing was issued, and shows the issue button only to those who may', () => {
    expect(renderToStaticMarkup(createElement(CostSheetVersionList, { versions: [], onOpen: () => undefined }))).toContain('No cost sheet has been issued')
    expect(renderToStaticMarkup(createElement(CostSheetVersions, { unitId: 'u', canIssue: true }))).toContain('Issue cost sheet')
    expect(renderToStaticMarkup(createElement(CostSheetVersions, { unitId: 'u', canIssue: false }))).not.toContain('Issue cost sheet')
    expect(renderToStaticMarkup(createElement(CostSheetVersions, { unitId: 'u', canIssue: true, canIssueNow: false }))).toMatch(/disabled=""[^>]*>Issue cost sheet/)
  })
})
