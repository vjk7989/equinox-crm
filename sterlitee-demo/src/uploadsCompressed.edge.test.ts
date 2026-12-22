import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const MB = 1024 * 1024
const hooks = vi.hoisted(() => ({ on: false, slots: [] as unknown[], next: 0 }))
vi.mock('react', async original => {
  const actual = await original<typeof import('react')>()
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!hooks.on) return actual.useState(initial)
      const { slots } = hooks
      const at = hooks.next++
      if (!(at in slots)) slots[at] = typeof initial === 'function' ? (initial as () => unknown)() : initial
      return [slots[at], (value: unknown) => { slots[at] = typeof value === 'function' ? (value as (current: unknown) => unknown)(slots[at]) : value }]
    },
  }
})
const cloud = vi.hoisted(() => ({ uploads: [] as { path: string; body: File; meta?: { contentType?: string } }[], signed: [] as Record<string, any>[], docs: [] as unknown[], failing: false }))
vi.mock('firebase/storage', () => ({
  ref: (_storage: unknown, path: string) => path,
  uploadBytes: async (path: string, body: File, meta?: { contentType?: string }) => { if (cloud.failing) throw new Error('offline'); cloud.uploads.push({ path, body, meta }) },
  getDownloadURL: vi.fn(), deleteObject: vi.fn(),
}))
vi.mock('firebase/functions', async original => ({ ...(await original<object>()), httpsCallable: () => async (data: Record<string, any>) => { cloud.signed.push(data); return { data: { url: 'https://signed.test/put', path: 'p' } } } }))
vi.mock('firebase/firestore', async original => ({ ...(await original<object>()), doc: () => ({}), arrayUnion: (item: unknown) => item, setDoc: async (_ref: unknown, data: unknown) => { cloud.docs.push(data) } }))
vi.mock('./firebase', () => ({ auth: {}, db: {}, functions: {}, storage: {} }))
vi.mock('./crm/context', async original => ({ ...(await original<object>()), useCrm: () => ({ role: { id: 'admin', view: [], create: [] }, user: { email: 'a@x.in' } }) }))
const field = { id: 'photo', entity: 'leads', label: 'Photo', type: 'file', required: false, order: 1, section: '', viewRoles: [], editRoles: [], showInList: false, filterable: false, active: true }
vi.mock('./crm/crmSettings', async original => { const actual = await original<{ DEFAULT_CRM_SETTINGS: object }>(); return { ...actual, useCrmSettings: () => ({ ...actual.DEFAULT_CRM_SETTINGS, fields: [field] }) } })
vi.mock('./hr/store', async original => ({ ...(await original<object>()), useDocument: () => ({ data: { name: 'Asha', documents: [] }, loading: false, error: '' }), useEmployees: () => ({ rows: [], loading: false, error: '' }) }))

const { uploadFloorPlan } = await import('./crm/floorPlanUpload')
const { uploadKyc } = await import('./crm/receivablesClient')
const { CustomFieldInputs } = await import('./crm/customFieldInputs')
const { EmployeeFile } = await import('./hr/pages/EmployeeFile')

const fileOf = (type: string, size: number, name: string) => new File([new Uint8Array(size)], name, { type })
function stubCanvas(output: number) {
  const canvas = { width: 0, height: 0, getContext: () => ({ drawImage: () => {} }), toBlob: (done: (blob: Blob) => void, type: string) => done(new Blob([new Uint8Array(output)], { type })) }
  vi.stubGlobal('createImageBitmap', async () => ({ width: 6000, height: 4000, close: () => {} }))
  vi.stubGlobal('document', { createElement: () => canvas })
  return canvas
}
const breakDecoder = () => vi.stubGlobal('createImageBitmap', async () => { throw new Error('corrupt') })

type Element = { type: any; props: Record<string, any> }
const walk = (node: any, out: Element[] = []): Element[] => {
  if (Array.isArray(node)) node.forEach(child => walk(child, out))
  else if (node && typeof node === 'object' && 'props' in node) { out.push(node); walk(node.props.children, out) }
  return out
}
const textOf = (node: any): string => (Array.isArray(node) ? node.map(textOf).join('') : node && typeof node === 'object' ? textOf(node.props?.children) : typeof node === 'string' || typeof node === 'number' ? String(node) : '')
// Each mounted component keeps its own hook state between draws.
const mount = (component: (props: any) => unknown, props: object) => { const slots: unknown[] = []; return () => { Object.assign(hooks, { on: true, slots, next: 0 }); try { return walk(component(props)) } finally { hooks.on = false } } }
const settle = () => new Promise(resolve => setTimeout(resolve, 20))

const puts: { headers: Record<string, string>; body: File }[] = []
beforeEach(() => {
  Object.assign(cloud, { uploads: [], signed: [], docs: [], failing: false })
  puts.length = 0
  vi.stubGlobal('fetch', async (_url: string, init: { headers: Record<string, string>; body: File }) => { puts.push(init); return { ok: true } })
})
afterEach(() => vi.unstubAllGlobals())

describe('floor plans', () => {
  it('a 20 MB photo that shrinks under 15 MB is accepted at 2,560 px, with matching type and extension', async () => {
    const canvas = stubCanvas(2 * MB)
    const plan = await uploadFloorPlan('V1', fileOf('image/jpeg', 20 * MB, 'plan.png'), '')
    expect(Math.max(canvas.width, canvas.height)).toBe(2560)
    const [{ path, body, meta }] = cloud.uploads
    expect([body.size, body.type, meta?.contentType]).toEqual([2 * MB, 'image/jpeg', 'image/jpeg'])
    expect(path).toMatch(/^villa-types\/V1\/[a-z0-9]+-plan\.jpg$/)
    expect(plan).toEqual({ label: 'plan', path, kind: 'image' })
  })
  it('exactly 15 MB passes and one byte more is refused when it cannot be shrunk', async () => {
    breakDecoder()
    await uploadFloorPlan('V1', fileOf('image/png', 15 * MB, 'a.png'), '')
    await expect(uploadFloorPlan('V1', fileOf('image/png', 15 * MB + 1, 'a.png'), '')).rejects.toThrow('Files can be 15 MB at most')
    expect(cloud.uploads).toHaveLength(1)
  })
  it('refuses HEIC, SVG and empty files, and reports a failed upload', async () => {
    for (const type of ['image/heic', 'image/svg+xml', '']) await expect(uploadFloorPlan('V1', fileOf(type, MB, 'a.jpg'), '')).rejects.toThrow('Only PNG, JPEG, WebP or PDF')
    await expect(uploadFloorPlan('V1', fileOf('image/png', 0, 'a.png'), '')).rejects.toThrow('This file is empty')
    cloud.failing = true
    stubCanvas(10)
    await expect(uploadFloorPlan('V1', fileOf('image/png', MB, 'a.png'), '')).rejects.toThrow('Upload failed')
  })
  it('storage.rules accept every image type the client sends, at the client limit', () => {
    const rules = readFileSync(new URL('../storage.rules', import.meta.url), 'utf8')
    const block = rules.slice(rules.indexOf('match /villa-types/'), rules.indexOf('match /cost-sheets/'))
    for (const type of ['image/png', 'image/jpeg', 'image/webp', 'application/pdf']) expect(block).toContain(`'${type}'`)
    expect(block).toContain('<= 15 * 1024 * 1024')
  })
})

describe('KYC', () => {
  it('signs, limits and sends the shrunk file', async () => {
    stubCanvas(MB)
    expect((await uploadKyc('B1', 0, 'PAN', fileOf('image/jpeg', 12 * MB, 'pan.jpg'))).ok).toBe(true)
    expect(JSON.stringify(cloud.signed[0])).toContain(`"size":${MB}`)
    expect(puts[0].headers).toEqual({ 'Content-Type': 'image/jpeg', 'x-goog-content-length-range': `0,${MB}` })
    expect(puts[0].body.size).toBe(MB)
  })
  it('refuses a corrupt photo over 10 MB, an empty file and WebP before asking for a link', async () => {
    breakDecoder()
    for (const file of [fileOf('image/png', 10 * MB + 1, 'a.png'), fileOf('image/png', 0, 'a.png'), fileOf('image/webp', MB, 'a.webp')]) expect((await uploadKyc('B1', 0, 'PAN', file)).ok).toBe(false)
    expect(cloud.signed).toEqual([])
    expect((await uploadKyc('B1', 0, 'PAN', fileOf('image/png', 10 * MB, 'a.png'))).ok).toBe(true)
  })
})

describe('custom field files', () => {
  const pick = async (file: File) => {
    const onChange = vi.fn()
    const draw = mount(CustomFieldInputs, { entity: 'leads', recordId: 'L1', values: {}, onChange })
    const input = () => draw().find(element => element.type === 'input' && element.props.type === 'file')!
    input().props.onChange({ target: { files: [file], value: 'x' } })
    await settle()
    return { onChange, busy: input().props.disabled, text: textOf(draw()) }
  }
  it('sends the shrunk photo under its own name', async () => {
    stubCanvas(MB)
    const { onChange, busy } = await pick(fileOf('image/png', 12 * MB, 'site photo.png'))
    expect(cloud.uploads.map(upload => [upload.path, upload.body.size, upload.body.type])).toEqual([['custom/leads/L1/photo/site_photo.png', MB, 'image/png']])
    expect(onChange).toHaveBeenCalledWith('photo', 'custom/leads/L1/photo/site_photo.png')
    expect(busy).toBe(false)
  })
  it('a file still over 10 MB is refused and the field can be used again', async () => {
    const { onChange, busy, text } = await pick(fileOf('application/pdf', 10 * MB + 1, 'big.pdf'))
    expect(text).toContain('Files can be 10 MB at most')
    expect([onChange.mock.calls.length, cloud.uploads.length, busy]).toEqual([0, 0, false])
  })
  it('a failed upload says so, stores nothing and frees the field', async () => {
    cloud.failing = true
    const { onChange, busy, text } = await pick(fileOf('application/pdf', 10, 'a.pdf'))
    expect(text).toContain('Upload failed. Try again')
    expect([onChange.mock.calls.length, busy]).toEqual([0, false])
  })
})

describe('employee documents', () => {
  const upload = async (file: File) => {
    const notify = vi.fn()
    const env = { settings: { departments: [], entities: [], letterTemplates: [], leaveTypes: [], onboarding: [] }, isHr: true, user: { email: 'a@x.in' }, role: { id: 'admin' }, directory: { users: [] }, notify }
    const tab = mount(EmployeeFile, { env, empId: 'E1', tab: 'documents', onTab: () => {} })().find(element => element.type?.name === 'DocumentsTab')!
    const draw = mount(tab.type, { ...tab.props, employee: { ...tab.props.employee, id: 'E1' } })
    draw().find(element => element.type === 'input' && element.props.type === 'file')!.props.onChange({ target: { files: [file] } })
    const button = () => draw().find(element => typeof element.props.onClick === 'function' && /upload/i.test(textOf(element)))!
    button().props.onClick()
    await settle()
    return { notify, busy: button().props.disabled }
  }
  it('stores the shrunk photo and its original name', async () => {
    stubCanvas(MB)
    const { notify } = await upload(fileOf('image/jpeg', 12 * MB, 'Aadhaar card.jpg'))
    expect(notify).toHaveBeenCalledWith('Uploaded')
    expect([cloud.uploads[0].body.size, cloud.uploads[0].body.type]).toEqual([MB, 'image/jpeg'])
    expect(cloud.uploads[0].path).toMatch(/^hr\/E1\/documents\/\d+-Aadhaar_card\.jpg$/)
    expect(JSON.stringify(cloud.docs[0])).toContain('Aadhaar card.jpg')
  })
  it('refuses a file still over 10 MB and reports a failed upload', async () => {
    breakDecoder()
    expect((await upload(fileOf('image/jpeg', 10 * MB + 1, 'a.jpg'))).notify).toHaveBeenCalledWith('Files must be 10 MB or smaller')
    expect(cloud.uploads).toEqual([])
    cloud.failing = true
    const { notify, busy } = await upload(fileOf('application/pdf', 10, 'a.pdf'))
    expect(notify).toHaveBeenCalledWith('Could not upload')
    expect([busy, cloud.docs.length]).toEqual([false, 0])
  })
})
