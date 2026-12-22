import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo, Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

type Rule = { source: string; headers: { key: string; value: string }[] }
const config = JSON.parse(readFileSync(new URL('../firebase.json', import.meta.url), 'utf8')) as { hosting: { target: string; rewrites?: { source: string; destination: string }[]; headers?: Rule[] }[] }
const crm = config.hosting.find(site => site.target === 'crm')!
const rules = crm.headers!

// Hosting applies every matching rule in order; a later rule wins for the same header.
const headersFor = (path: string) => Object.fromEntries(rules
  .filter(rule => rule.source === '**' || (rule.source === '/assets/**' && path.startsWith('/assets/')))
  .flatMap(rule => rule.headers.map(header => [header.key, header.value])))

describe('crm cache headers', () => {
  it('knows every source pattern it checks', () => {
    expect(rules.every(rule => rule.source === '**' || rule.source === '/assets/**')).toBe(true)
  })
  it('caches hashed assets for a year', () => {
    expect(headersFor('/assets/index-abc.js')['Cache-Control']).toBe('public, max-age=31536000, immutable')
  })
  it('always revalidates the page, at every SPA path', () => {
    for (const path of ['/', '/index.html', '/leads']) expect(headersFor(path)['Cache-Control']).toBe('no-cache')
  })
  it('keeps COOP on all paths', () => {
    for (const path of ['/', '/index.html', '/assets/index-abc.js']) expect(headersFor(path)['Cross-Origin-Opener-Policy']).toBe('same-origin-allow-popups')
  })
})

// Runs the crm rewrites through superstatic, the server behind Firebase's hosting emulator.
// Rewrites only: on Windows it turns header globs into backslash paths, so no header rule would match.
describe('crm rewrites', () => {
  const root = mkdtempSync(join(tmpdir(), 'hosting-'))
  let server: Server
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`)
    return [response.status, await response.text()]
  }
  beforeAll(async () => {
    mkdirSync(join(root, 'assets'))
    writeFileSync(join(root, 'index.html'), 'APP')
    writeFileSync(join(root, '404.html'), 'NOT FOUND')
    writeFileSync(join(root, 'assets', 'index-abc.js'), 'JS')
    const superstatic = createRequire(import.meta.url)('superstatic')
    const app = superstatic.server({ port: 0, cwd: root, config: { public: '.', rewrites: crm.rewrites }, errorPage: join(root, '404.html') })
    await new Promise<void>(resolve => { server = app.listen(() => resolve()) })
  })
  afterAll(() => { server.close(); rmSync(root, { recursive: true, force: true }) })

  it('serves existing assets', async () => {
    expect(await get('/assets/index-abc.js')).toEqual([200, 'JS'])
  })
  it('answers a missing chunk with 404, not the app page', async () => {
    for (const path of ['/assets/old-123.js', '/assets/sub/old.css']) expect(await get(path)).toEqual([404, 'NOT FOUND'])
  })
  it('still serves the app on every other path', async () => {
    for (const path of ['/', '/leads/L1', '/assetsx']) expect(await get(path)).toEqual([200, 'APP'])
  })
})
