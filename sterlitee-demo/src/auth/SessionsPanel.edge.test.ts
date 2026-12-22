import { createElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from './miniRender.testutil'

const remote = vi.hoisted(() => ({ call: vi.fn() }))
vi.mock('react', async original => (await import('./miniRender.testutil')).miniHooks(await original<typeof import('react')>()))
vi.mock('../firebase', () => ({ db: {}, functions: {}, auth: {} }))
vi.mock('firebase/functions', () => ({ httpsCallable: (_functions: unknown, name: string) => (data: unknown) => remote.call(name, data) }))
vi.mock('./session', async original => ({ ...(await original<typeof import('./session')>()), deviceId: () => 'device-this' }))

import { SessionsPanel } from './SessionsPanel'

const device = (deviceId: string, label: string, endedAt: string | null = null) => ({ deviceId, label, firstSeen: '2026-12-22T08:00:00Z', lastSeen: '2026-12-22T09:00:00Z', endedAt })
const MINE = [device('device-this', 'Chrome on Windows'), device('device-phone', 'Chrome on Android'), device('device-old', 'Old laptop', '2026-12-01T00:00:00Z')]
const PEOPLE = [{ email: 'ravi@x.com', name: 'Ravi' }, { email: 'mia@x.com', name: 'Mia' }]
let list: (data: { email?: string }) => Promise<unknown>
const open = async (people?: typeof PEOPLE) => { const view = mount(() => createElement(SessionsPanel, { people })); await view.settle(); return view }
const calls = (name: string) => remote.call.mock.calls.filter(call => call[0] === name).map(call => call[1])
const pick = async (view: Awaited<ReturnType<typeof open>>, email: string) => { (view.find(host => host.type === 'select')[0].props.onChange as (event: unknown) => void)({ target: { value: email } }); view.refresh() }

beforeEach(() => {
  list = data => Promise.resolve({ data: { sessions: data.email ? [device('device-this', 'Same browser id')] : MINE } })
  remote.call.mockReset().mockImplementation((name: string, data: { email?: string }) => (name === 'sessionList' ? list(data) : Promise.resolve({ data: { ended: 1 } })))
})

describe('SessionsPanel', () => {
  it('shows only my own open devices, marks this one and offers no picker', async () => {
    const view = await open()
    expect(calls('sessionList')).toEqual([{}])
    expect(view.find(host => host.type === 'select')).toHaveLength(0)
    expect(view.text()).toContain('Chrome on Windows (this device)')
    expect(view.text().split('(this device)')).toHaveLength(2)
    expect(view.text()).not.toContain('Old laptop')
  })
  it('ends one device only, then reads the list again', async () => {
    const view = await open()
    view.click(view.find(host => host.type === 'button')[1])
    await view.settle()
    expect(calls('sessionEnd')).toEqual([{ deviceId: 'device-phone' }])
    expect(calls('sessionList')).toHaveLength(2)
  })
  it('ends all, and a second click while it runs does nothing', async () => {
    let done: (value: unknown) => void = () => {}
    const view = await open()
    remote.call.mockImplementation((name: string, data) => (name === 'sessionList' ? list(data) : new Promise(resolve => { done = resolve })))
    view.click(view.button('Sign out all devices'))
    expect(view.find(host => host.type === 'button').every(host => host.props.disabled)).toBe(true)
    view.click(view.button('Sign out all devices'))
    list = () => Promise.resolve({ data: { sessions: [] } })
    done({ data: { ended: 2 } })
    await view.settle()
    expect(calls('sessionEnd')).toEqual([{ all: true }])
    expect(view.text()).toContain('No signed-in devices.')
  })
  it('an admin picks another person: their devices, their email on every call, no this-device mark', async () => {
    const view = await open(PEOPLE)
    expect(view.text()).toContain('MeRaviMia')
    await pick(view, 'ravi@x.com')
    await view.settle()
    expect(calls('sessionList').slice(-1)[0]).toEqual({ email: 'ravi@x.com' })
    expect(view.text()).not.toContain('(this device)')
    view.click(view.button('Sign out'))
    await view.settle()
    expect(calls('sessionEnd')).toEqual([{ deviceId: 'device-this', email: 'ravi@x.com' }])
  })
  it('a slow answer for the previous person never shows under the next one', async () => {
    const answers: Record<string, (value: unknown) => void> = {}
    list = data => new Promise(resolve => { answers[data.email ?? 'me'] = resolve })
    const view = await open(PEOPLE)
    await pick(view, 'ravi@x.com')
    await pick(view, 'mia@x.com')
    answers['mia@x.com']({ data: { sessions: [device('device-mia1', 'Mia phone')] } })
    answers['ravi@x.com']({ data: { sessions: [device('device-ravi', 'Ravi phone')] } })
    answers.me({ data: { sessions: MINE } })
    await view.settle()
    expect(view.text()).toContain('Mia phone')
    expect(view.text()).not.toContain('Ravi phone')
    expect(view.text()).not.toContain('Chrome')
  })
  it('loading, then empty', async () => {
    let answer: (value: unknown) => void = () => {}
    list = () => new Promise(resolve => { answer = resolve })
    const view = await open()
    expect(view.text()).not.toContain('No signed-in devices.')
    expect(view.find(host => String(host.props.className).includes('sk')).length).toBeGreaterThan(0)
    answer({ data: { sessions: [] } })
    await view.settle()
    expect(view.text()).toContain('No signed-in devices.')
    expect(view.button('Sign out')).toBeUndefined()
  })
  it('a failed list shows the error, and Retry recovers', async () => {
    const good = list
    list = () => Promise.reject(Object.assign(new Error('INTERNAL'), { code: 'functions/not-found' }))
    const view = await open()
    expect(view.text()).toContain("Couldn't reach the server")
    list = good
    view.click(view.button('Retry'))
    await view.settle()
    expect(view.text()).toContain('Chrome on Windows')
    expect(view.text()).not.toContain("Couldn't reach")
  })
  it('a refused end shows the server reason, keeps the list and frees the buttons', async () => {
    const view = await open(PEOPLE)
    await pick(view, 'ravi@x.com')
    await view.settle()
    remote.call.mockImplementation((name: string, data) => (name === 'sessionList' ? list(data) : Promise.reject(Object.assign(new Error('Only the owner can end the owner\u2019s sessions'), { code: 'functions/permission-denied' }))))
    view.click(view.button('Sign out'))
    await view.settle()
    expect(view.text()).toContain('Only the owner can end')
    expect(view.text()).toContain('Same browser id')
    expect(view.button('Sign out').props.disabled).toBeFalsy()
  })
  // sessions.ts answers functions/not-found with this text for a person who has never signed in.
  it('a person with no account yet is not reported as a connection problem', async () => {
    list = data => (data.email ? Promise.reject(Object.assign(new Error('No account for that email'), { code: 'functions/not-found' })) : Promise.resolve({ data: { sessions: MINE } }))
    const view = await open(PEOPLE)
    await pick(view, 'mia@x.com')
    await view.settle()
    expect(view.text()).not.toContain("Couldn't reach the server")
  })
})
