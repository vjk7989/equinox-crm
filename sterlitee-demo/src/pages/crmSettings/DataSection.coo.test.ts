import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const audit = vi.hoisted(() => ({ logAudit: vi.fn() }))
vi.mock('../../auth/activityLog', () => audit)
// Every export now asks exportPermit for the watermark first.
const permit = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('../../firebase', () => ({ db: {}, functions: {}, auth: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => permit.call(name, data) }))
const WATERMARK = 'Exported by Asha (a@x.com) on 22 Dec 2026, 14:05 IST'
const exported = () => new Promise(resolve => setImmediate(resolve))

import { DEFAULT_LISTS } from '../../../functions/src/crm/listsLib'
import { DEFAULT_STATUSES } from '../../crm/leadStatuses'
import type { Deal, Lead, Payment } from '../../data'
import { DataSection, type DataSectionProps } from './DataSection'
import { parseCsv } from '../../crm/leadImport'

// B11: export panel is admin-only and every export is audited.
const props = (extra: Partial<DataSectionProps> = {}): DataSectionProps => ({
  isAdmin: true, lists: DEFAULT_LISTS, statuses: DEFAULT_STATUSES,
  leads: [{ id: 'L1', name: 'Asha', status: 'pre-rnr' } as unknown as Lead, { id: 'L2', name: 'Ravi' } as unknown as Lead],
  deals: [] as Deal[], payments: [{ id: 'P1' } as unknown as Payment],
  notify: vi.fn(), ...extra,
})

// DataSection uses no hooks, so its element tree can be walked to reach button handlers.
function buttons(node: ReactNode): ReactElement<{ onClick: () => void; children: ReactNode }>[] {
  if (Array.isArray(node)) return node.flatMap(buttons)
  if (!isValidElement(node)) return []
  const element = node as ReactElement<{ children?: ReactNode; onClick?: () => void }>
  const own = element.type === 'button' ? [element as ReactElement<{ onClick: () => void; children: ReactNode }>] : []
  return [...own, ...buttons(element.props.children)]
}
const label = (button: ReactElement<{ children: ReactNode }>) => [button.props.children].flat(3).join('')

const downloads: Array<{ name: string; blob: Blob }> = []
beforeEach(() => {
  vi.clearAllMocks()
  permit.call.mockResolvedValue({ data: { watermark: WATERMARK } })
  downloads.length = 0
  let lastBlob: Blob | null = null
  vi.stubGlobal('URL', { createObjectURL: (blob: Blob) => { lastBlob = blob; return 'blob:x' }, revokeObjectURL: vi.fn() })
  vi.stubGlobal('document', { createElement: () => { const link = { href: '', download: '', click: () => downloads.push({ name: link.download, blob: lastBlob as Blob }), remove: () => {} }; return link }, body: { appendChild: () => {} } })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('B11 DataSection', () => {
  it('renders nothing for a non-admin', () => {
    expect(DataSection(props({ isAdmin: false }))).toBeNull()
    expect(renderToStaticMarkup(createElement(DataSection, props({ isAdmin: false })))).toBe('')
  })

  it('non-admin: nothing is exported or audited even with data', () => {
    expect(buttons(DataSection(props({ isAdmin: false })))).toEqual([])
    expect(audit.logAudit).not.toHaveBeenCalled()
  })

  it('admin sees three export buttons with counts, including zero', () => {
    const html = renderToStaticMarkup(createElement(DataSection, props()))
    expect(html).toContain('Export Leads (2)')
    expect(html).toContain('Export Deals (0)')
    expect(html).toContain('Export Payments (1)')
  })

  it.each([['Leads', 'leads', 2], ['Deals', 'deals', 0], ['Payments', 'payments', 1]] as const)('Export %s downloads a csv and logs an export audit', async (text, kind, count) => {
    const all = buttons(DataSection(props()))
    const button = all.find(item => label(item).includes(`Export ${text}`))
    expect(button).toBeDefined()
    button!.props.onClick()
    await exported()
    expect(permit.call).toHaveBeenCalledWith('exportPermit', { dataset: kind, rows: count })
    expect(downloads).toHaveLength(1)
    expect(downloads[0].name).toMatch(new RegExp(`^${kind}-\\d{4}-\\d{2}-\\d{2}\\.csv$`))
    expect(audit.logAudit).toHaveBeenCalledTimes(1)
    expect(audit.logAudit).toHaveBeenCalledWith('export', `${kind} ${count} rows`)
    const bytes = new Uint8Array(await downloads[0].blob.arrayBuffer())
    // BOM so Excel opens UTF-8 correctly (Blob.text() strips it, so check raw bytes)
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf])
    const body = await downloads[0].blob.text()
    expect(body).not.toContain('undefined')
    expect(body.trimEnd().split('\r\n').pop()).toBe(`"${WATERMARK}"`)
  })

  it('a refused permit means no file, no export audit and the server message', async () => {
    permit.call.mockRejectedValue({ code: 'functions/resource-exhausted', message: 'Export limit reached. Try again later.' })
    const notify = vi.fn()
    buttons(DataSection(props({ notify }))).find(item => label(item).includes('Export Leads'))!.props.onClick()
    await exported()
    expect(downloads).toHaveLength(0)
    expect(audit.logAudit).not.toHaveBeenCalled()
    expect(notify).toHaveBeenCalledWith('Export limit reached. Try again later.')
  })

  it('an exported file can be imported again: the watermark line is not a row', async () => {
    buttons(DataSection(props())).find(item => label(item).includes('Export Leads'))!.props.onClick()
    await exported()
    expect(parseCsv(await downloads[0].blob.text())).toHaveLength(3)
    expect(parseCsv('name,phone\r\nExported by hand,9876543210\r\n')).toHaveLength(2)
  })

  it('lead export uses status labels, not ids', async () => {
    buttons(DataSection(props())).find(item => label(item).includes('Export Leads'))!.props.onClick()
    await exported()
    const body = await downloads[0].blob.text()
    expect(body).toContain('RNR')
    expect(body).not.toContain('pre-rnr')
  })
})
