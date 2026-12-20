import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { readFileSync } from 'node:fs'

// No DOM here: drive AssigneeField as a plain function with a one-slot useState.
const hook: { has: boolean; value: unknown } = { has: false, value: undefined }
vi.mock('react', async importOriginal => ({
  ...(await importOriginal<typeof import('react')>()),
  useState: (init: unknown) => [hook.has ? hook.value : init, (next: unknown) => { hook.has = true; hook.value = next }],
}))

const { assignChanges, reassignOutcome } = await import('./bulkActions')
const { AssigneeField } = await import('./staff')
const { DEFAULT_ASSIGN, reasonError } = await import('../../functions/src/crm/assignLib')

type El = ReactElement<Record<string, any>>
const all = (node: unknown, out: El[] = []): El[] => {
  if (Array.isArray(node)) { node.forEach(child => all(child, out)); return out }
  if (!node || typeof node !== 'object') return out
  const el = node as El
  out.push(el)
  all(el.props?.children, out)
  return out
}
const staff = [{ email: 'asha@sterlitee.com', name: 'Asha' }, { email: 'ravi@sterlitee.com', name: 'Ravi' }]
const required = { ...DEFAULT_ASSIGN, requireReason: true }
const optional = { ...DEFAULT_ASSIGN, requireReason: false }
const lead = { id: 'L1', exec: 'Asha', execEmail: 'asha@sterlitee.com' }

const field = (props: { askReason: boolean; assignment?: typeof required; record?: Record<string, unknown> }) => {
  const onChange = vi.fn()
  const render = () => all(AssigneeField({ record: props.record ?? lead, staff, askReason: props.askReason, assignment: props.assignment ?? required, onChange }))
  const select = (value: string) => render().find(el => el.type === 'select')!.props.onChange({ target: { value } })
  const type = (reason: string) => render().find(el => el.type === 'input')!.props.onChange({ target: { value: reason } })
  const button = (label: string) => render().find(el => el.type === 'button' && el.props.children === label)!.props.onClick()
  const error = () => render().find(el => el.type === 'em')?.props.children
  const open = () => render().some(el => el.type === 'input')
  return { onChange, select, type, button, error, open }
}

// The bulk Assign dialog: Confirm is disabled while reasonError is set, otherwise it writes assignChanges.
const bulk = (settings: typeof required, person: { email: string; name: string }, reason: string) =>
  reasonError(settings, reason) ? { error: reasonError(settings, reason) } : { changes: assignChanges(person, reason) }

beforeEach(() => { hook.has = false; hook.value = undefined })

describe('C. reassignOutcome matches bulk assign', () => {
  const reasons = ['', ' ', '\t\n', 'ok', '  padded  ', 'x'.repeat(299), 'x'.repeat(300), 'x'.repeat(301), ' ' + 'y'.repeat(305), '\u00a0\u2003', 'नमस्ते']
  const people = [staff[0], { email: 'Mixed@Sterlitee.com', name: 'Mixed' }, { email: '', name: '' }]
  for (const settings of [required, optional]) for (const person of people) for (const reason of reasons) {
    it(`same outcome: requireReason=${settings.requireReason} person=${JSON.stringify(person.email)} reason=${JSON.stringify(reason.slice(0, 12))}(${reason.length})`, () => {
      expect(reassignOutcome(settings, person, reason)).toEqual(bulk(settings, person, reason))
    })
  }

  it.each(['', ' ', '\t', '\n\r ', '\u00a0', '\u3000', '\ufeff'])('requireReason refuses blank reason %j', reason => {
    expect(reassignOutcome(required, staff[1], reason)).toEqual({ error: expect.stringMatching(/reason/i) })
  })

  it('requireReason refuses a zero-width-only reason', () => {
    expect(reassignOutcome(required, staff[1], '\u200b\u200b')).toHaveProperty('error')
  })

  it.each([[299, 299], [300, 300], [301, 300]])('reason of %i chars is written as %i chars', (length, written) => {
    const out = reassignOutcome(required, staff[1], 'r'.repeat(length)) as { changes: Record<string, string> }
    expect(out.changes.reassignReason).toHaveLength(written)
  })

  it('trims before capping, so leading spaces do not eat into 300', () => {
    const out = reassignOutcome(required, staff[1], '     ' + 'r'.repeat(300) + '   ') as { changes: Record<string, string> }
    expect(out.changes.reassignReason).toBe('r'.repeat(300))
  })

  it('cap does not cut an emoji in half', () => {
    const out = reassignOutcome(required, staff[1], 'r'.repeat(299) + '😀') as { changes: Record<string, string> }
    expect(out.changes.reassignReason).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/)
  })

  it('writes only exec, execEmail and reassignReason', () => {
    const out = reassignOutcome(required, staff[1], 'territory') as { changes: Record<string, unknown> }
    expect(Object.keys(out.changes).sort()).toEqual(['exec', 'execEmail', 'reassignReason'])
  })

  it('whitespace reason when optional writes no reassignReason key at all', () => {
    expect(reassignOutcome(optional, staff[1], '   ')).toEqual({ changes: { exec: 'Ravi', execEmail: 'ravi@sterlitee.com' } })
  })
})

describe('C. AssigneeField (side panel and record page)', () => {
  it('lead: picking a new owner asks for a reason and writes nothing yet', () => {
    const f = field({ askReason: true })
    f.select('ravi@sterlitee.com')
    expect(f.open()).toBe(true)
    expect(f.onChange).not.toHaveBeenCalled()
  })

  it('lead + requireReason: blank or whitespace reason is refused', () => {
    const f = field({ askReason: true })
    f.select('ravi@sterlitee.com')
    f.button('Reassign')
    expect(f.error()).toMatch(/reason/i)
    f.type('   ')
    f.button('Reassign')
    expect(f.error()).toMatch(/reason/i)
    expect(f.onChange).not.toHaveBeenCalled()
  })

  it('lead + requireReason: a reason writes exactly what bulk assign writes', () => {
    const f = field({ askReason: true })
    f.select('ravi@sterlitee.com')
    f.type('  ' + 'q'.repeat(320))
    f.button('Reassign')
    expect(f.onChange).toHaveBeenCalledTimes(1)
    expect(f.onChange).toHaveBeenCalledWith(assignChanges(staff[1], '  ' + 'q'.repeat(320)))
    expect(f.open()).toBe(false)
  })

  it('typing after an error clears the error', () => {
    const f = field({ askReason: true })
    f.select('ravi@sterlitee.com')
    f.button('Reassign')
    f.type('x')
    expect(f.error()).toBeFalsy()
  })

  it('lead + optional reason: still asks, and empty reason writes owner only', () => {
    const f = field({ askReason: true, assignment: optional })
    f.select('ravi@sterlitee.com')
    expect(f.open()).toBe(true)
    f.button('Reassign')
    expect(f.onChange).toHaveBeenCalledWith({ exec: 'Ravi', execEmail: 'ravi@sterlitee.com' })
  })

  it('Cancel writes nothing and closes', () => {
    const f = field({ askReason: true })
    f.select('ravi@sterlitee.com')
    f.type('because')
    f.button('Cancel')
    expect(f.onChange).not.toHaveBeenCalled()
    expect(f.open()).toBe(false)
  })

  it('choosing the current owner does not open the reason prompt or change the owner', () => {
    const f = field({ askReason: true })
    f.select('asha@sterlitee.com')
    expect(f.open()).toBe(false)
    for (const [changes] of f.onChange.mock.calls) expect(changes).toMatchObject({ exec: 'Asha', execEmail: 'asha@sterlitee.com' })
  })

  it('unknown person writes nothing on confirm', () => {
    const f = field({ askReason: true })
    f.select('ghost@sterlitee.com')
    f.type('reason')
    f.button('Reassign')
    expect(f.onChange).not.toHaveBeenCalled()
    expect(f.open()).toBe(false)
  })

  it('empty person writes nothing on confirm', () => {
    const f = field({ askReason: true })
    f.select('')
    if (f.open()) { f.type('reason'); f.button('Reassign') }
    for (const [changes] of f.onChange.mock.calls) expect(changes).toEqual({})
  })

  it('mixed-case email resolves to the staff entry', () => {
    const f = field({ askReason: true })
    f.select(' RAVI@Sterlitee.com ')
    f.type('area')
    f.button('Reassign')
    expect(f.onChange).toHaveBeenCalledWith({ exec: 'Ravi', execEmail: 'ravi@sterlitee.com', reassignReason: 'area' })
  })

  it('non-lead record changes at once with no reason field', () => {
    const f = field({ askReason: false, record: { id: 'T1', exec: 'Asha', execEmail: 'asha@sterlitee.com' } })
    f.select('ravi@sterlitee.com')
    expect(f.onChange).toHaveBeenCalledWith({ exec: 'Ravi', execEmail: 'ravi@sterlitee.com' })
    expect(f.open()).toBe(false)
  })

  it('non-lead record with unknown person writes an empty patch only', () => {
    const f = field({ askReason: false })
    f.select('ghost@sterlitee.com')
    expect(f.onChange).toHaveBeenCalledWith({})
  })

  it('side panel and record page both route owner changes through AssigneeField, asking for leads', () => {
    const drawer = readFileSync(new URL('./RecordDrawer.tsx', import.meta.url), 'utf8')
    const page = readFileSync(new URL('../pages/RecordPage.tsx', import.meta.url), 'utf8')
    expect(drawer).toMatch(/<AssigneeField[^>]*askReason=\{config\.module === 'leads'\}[^>]*assignment=\{assignment\}/)
    expect(page).toMatch(/<AssigneeField[^>]*askReason=\{lead\}[^>]*assignment=\{assignment\}/)  })

  it('lead with no owner yet still asks for a reason', () => {
    const f = field({ askReason: true, record: { id: 'L2' } })
    f.select('ravi@sterlitee.com')
    expect(f.open()).toBe(true)
  })
})
