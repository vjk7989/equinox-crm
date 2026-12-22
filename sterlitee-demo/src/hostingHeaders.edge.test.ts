import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { AddressInfo, Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

type Site = { target: string; rewrites: { source: string; destination: string }[]; headers: { source: string; headers: { key: string; value: string }[] }[] }
const root = fileURLToPath(new URL('..', import.meta.url))
const sites = (JSON.parse(readFileSync(join(root, 'firebase.json'), 'utf8')) as { hosting: Site[] }).hosting
const crm = sites.find(site => site.target === 'crm')!

describe('crm header rules', () => {
  it('the long cache comes after no-cache, so it wins, and only for /assets', () => {
    const cache = crm.headers.flatMap(rule => rule.headers.filter(header => header.key.toLowerCase() === 'cache-control').map(header => [rule.source, header.value]))
    expect(cache).toEqual([['**', 'no-cache'], ['/assets/**', 'public, max-age=31536000, immutable']])
  })
  it('COOP is set once, on every path, for the crm and the questionnaire', () => {
    for (const target of ['crm', 'questionnaire']) {
      const coop = sites.find(site => site.target === target)!.headers.flatMap(rule => rule.headers.filter(header => header.key === 'Cross-Origin-Opener-Policy').map(header => [rule.source, header.value]))
      expect(coop).toEqual([['**', 'same-origin-allow-popups']])
    }
  })
  it('no unhashed file can land in /assets, and the missing-asset target never exists', () => {
    expect(existsSync(join(root, 'public', 'assets'))).toBe(false)
    expect(existsSync(join(root, 'public', '__missing_asset__'))).toBe(false)
    expect(readFileSync(join(root, 'vite.config.ts'), 'utf8')).not.toMatch(/(entry|chunk|asset)FileNames(?![^\n]*\[hash\])/)
  })
})

describe('crm rewrites through superstatic', () => {
  const site = mkdtempSync(join(tmpdir(), 'hosting-edge-'))
  let server: Server
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`)
    return [response.status, await response.text()]
  }
  beforeAll(async () => {
    mkdirSync(join(site, 'assets'))
    for (const [name, body] of [['index.html', 'APP'], ['404.html', 'NOT FOUND'], ['brand-mark.png', 'PNG'], ['assets/index-abc.js', 'JS']]) writeFileSync(join(site, name), body)
    const superstatic = createRequire(import.meta.url)('superstatic')
    const app = superstatic.server({ port: 0, cwd: site, config: { public: '.', rewrites: crm.rewrites }, errorPage: join(site, '404.html') })
    await new Promise<void>(resolve => { server = app.listen(() => resolve()) })
  })
  afterAll(() => { server.close(); rmSync(site, { recursive: true, force: true }) })

  it.each(['/assets/gone-1.js?v=2', '/assets/a/b/c.css', '/assets/gone.js.map', '/assets/no-extension'])('missing %s is 404, not the app', async path => {
    expect(await get(path)).toEqual([404, 'NOT FOUND'])
  })
  it.each([['/assets/index-abc.js?v=2', 'JS'], ['/brand-mark.png', 'PNG'], ['/portal', 'APP'], ['/gre/desk?x=1', 'APP'], ['/leads/assets/x.js', 'APP']])('%s serves %s', async (path, body) => {
    expect(await get(path)).toEqual([200, body])
  })
})
