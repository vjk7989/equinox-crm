import { describe, expect, it } from 'vitest'
import { APPROVAL_TYPES, buildSteps, DEFAULT_APPROVALS, sanitizeApprovals, type ApprovalBand, type Approver } from './approvalsLib'

const role = (name: string): Approver => ({ kind: 'role', role: name })
const person = (email: string): Approver => ({ kind: 'person', email })
const TYPE = 'vendor-payment'
const names = (chain: unknown, subject: Record<string, unknown> = {}, amount = 500, extra: object = {}, requester = 'me@x.com') =>
  buildSteps(TYPE, amount, sanitizeApprovals({ chains: { [TYPE]: chain }, ...extra }), { email: requester }, subject).map(({ approver }) => (approver.kind === 'role' ? approver.role : approver.email))

// The rule before bands could carry names.
const before = (bandsGiven: ApprovalBand[], amount: number, selfApprove: boolean, me: string) => {
  const bands = [...bandsGiven].sort((a, b) => (a.upTo ?? Infinity) - (b.upTo ?? Infinity))
  const band = bands.find(item => item.upTo === null || amount <= item.upTo) ?? bands[bands.length - 1]
  const out: Approver[] = []
  for (const step of band.steps) {
    if (!selfApprove && step.kind === 'person' && step.email === me) continue
    if (!out.some(row => JSON.stringify(row) === JSON.stringify(step))) out.push(step)
  }
  return out.length ? out : [role('admin')]
}

describe('bands that name nothing', () => {
  it('give the same approvers as before for any subject', () => {
    let seed = 7
    const next = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit
    const people = [role('admin'), role('manager'), person('me@x.com'), person('b@x.com')]
    for (let round = 0; round < 2000; round++) {
      const chain = Array.from({ length: 1 + next(4) }, (): ApprovalBand => ({ upTo: next(4) ? next(5) * 100 : null, steps: Array.from({ length: 1 + next(3) }, () => people[next(4)]) }))
      const selfApprove = !next(2)
      const amount = [0, 100, 101, 400, 1e12, NaN][next(6)]
      const settings = sanitizeApprovals({ chains: { [TYPE]: chain }, selfApprove })
      const steps = buildSteps(TYPE, amount, settings, { email: 'ME@x.com' }, { projectId: 'p', entityId: 'e', categoryIds: ['a', 'b'] })
      expect(steps.map(row => row.approver)).toEqual(before(chain, amount, selfApprove, 'me@x.com'))
    }
  })
  it('leave the defaults of every type alone', () => {
    const settings = sanitizeApprovals(undefined)
    for (const type of APPROVAL_TYPES) expect(buildSteps(type, 1, settings, { email: 'z@x.com' }, { projectId: 'p' }).map(row => row.approver)).toEqual(before(DEFAULT_APPROVALS.chains[type], 1, false, 'z@x.com'))
  })
  it('stay unnamed when a name is blank or null', () => expect(sanitizeApprovals({ chains: { [TYPE]: [{ upTo: null, steps: [role('a')], projectId: '', entityId: null }] } }).chains[TYPE]).toEqual([{ upTo: null, steps: [role('a')] }]))
})

describe('named bands', () => {
  const open = { upTo: null, steps: [role('general')] }
  it('rank project over category over company', () => {
    const chain = [open, { upTo: null, steps: [role('company')], entityId: 'e' }, { upTo: null, steps: [role('category')], categoryId: 'c' }, { upTo: null, steps: [role('project')], projectId: 'p' }]
    expect(names(chain, { projectId: 'p', entityId: 'e', categoryId: 'c' })).toEqual(['project'])
    expect(names(chain, { entityId: 'e', categoryId: 'c' })).toEqual(['category'])
    expect(names(chain, { entityId: 'e' })).toEqual(['company'])
    expect(names(chain, {})).toEqual(['general'])
  })
  it('need every name on the band to match', () => {
    const chain = [open, { upTo: null, steps: [role('both')], projectId: 'p', categoryId: 'c' }]
    expect(names(chain, { projectId: 'p', categoryIds: ['x'] })).toEqual(['general'])
    expect(names(chain, { projectId: 'p', categoryIds: ['c'] })).toEqual(['both'])
  })
  it('cover the upper amount itself and not one more', () => {
    const chain = [open, { upTo: 1000, steps: [role('project')], projectId: 'p' }]
    expect(names(chain, { projectId: 'p' }, 1000)).toEqual(['project'])
    expect(names(chain, { projectId: 'p' }, 1001)).toEqual(['general'])
  })
  it('do not disturb an unnamed band with the same upper amount', () => {
    const chain = [{ upTo: 1000, steps: [role('project')], projectId: 'p' }, { upTo: 1000, steps: [role('small')] }, open]
    expect(names(chain, { projectId: 'q' }, 1000)).toEqual(['small'])
    expect(names(chain, { projectId: 'p' }, 1000)).toEqual(['project'])
  })
  it('alone leave other subjects on the default chain', () => expect(names([{ upTo: null, steps: [role('project')], projectId: 'p' }], { projectId: 'q' })).toEqual(names(undefined)))
  it('never match a subject without the name or an unknown id', () => {
    const chain = [open, { upTo: null, steps: [role('project')], projectId: 'gone' }]
    for (const projectId of [undefined, null, '', 'p', 7]) expect(names(chain, { projectId })).toEqual(['general'])
  })
  it('with no approver or an unreadable name are dropped, not widened', () => {
    expect(names([open, { upTo: null, steps: [], projectId: 'p' }, { upTo: null, steps: [role('x')], projectId: 7 }, { upTo: null, steps: [role('x')], categoryId: ['c'] }], { projectId: 'p' })).toEqual(['general'])
  })
})

describe('several categories', () => {
  const chain = [{ upTo: null, steps: [role('general')] }, { upTo: null, steps: [role('steelhead')], categoryId: 'steel' }, { upTo: null, steps: [role('steelhead'), role('second')], categoryId: 'cement' }, { upTo: null, steps: [person('me@x.com')], categoryId: 'tiles' }]
  it('ask each approver once', () => expect(names(chain, { categoryIds: ['steel', 'cement'] })).toEqual(['steelhead', 'second']))
  it('fall back to the unnamed band for an empty list', () => expect(names(chain, { categoryIds: [] })).toEqual(['general']))
  it('ask an admin when the only approver of the only category is the requester', () => expect(names(chain, { categoryIds: ['tiles'] })).toEqual(['admin']))
  it('still need someone for a category whose only approver is the requester', () => expect(names(chain, { categoryIds: ['steel', 'tiles'] })).toEqual(['steelhead', 'admin']))
  it('keep the requester when self approval is on', () => expect(names(chain, { categoryIds: ['steel', 'tiles'] }, 1, { selfApprove: true })).toEqual(['steelhead', 'me@x.com']))
})
