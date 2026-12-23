import { execSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { build } from 'vite'
import config from '../../vite.config.ts'

// Builds a tiny page with the release plugin of the real config.
const plugins = () => config.plugins.flat().filter(plugin => plugin?.name === 'release')
let root
let count = 0
const release = async (code = 'document.title = "one"') => {
  const from = join(root, `app${count += 1}`)
  mkdirSync(from)
  writeFileSync(join(from, 'index.html'), '<!doctype html><html><head><title>x</title></head><body><script type="module" src="./main.js"></script></body></html>')
  writeFileSync(join(from, 'main.js'), code)
  await build({ configFile: false, root: from, base: './', logLevel: 'silent', plugins: plugins(), build: { outDir: join(from, 'dist') } })
  const html = readFileSync(join(from, 'dist/index.html'), 'utf8')
  const tags = [...html.matchAll(/<meta name="release" content="([^"]*)">/g)].map(match => match[1])
  return { tags, live: JSON.parse(readFileSync(join(from, 'dist/version.json'), 'utf8')).release }
}

beforeAll(() => { root = mkdtempSync(join(tmpdir(), 'release-build-')) })
afterAll(() => { rmSync(root, { recursive: true, force: true }) })
beforeEach(() => { vi.stubEnv('VITE_RELEASE', ''); vi.stubEnv('GITHUB_SHA', '') })
afterEach(() => { vi.unstubAllEnvs() })
const noGit = () => vi.stubEnv('GIT_DIR', join(root, 'none'))

describe('the release id of a build', () => {
  it('the real config carries the plugin once, for builds only', () => {
    expect(plugins()).toHaveLength(1)
    expect(plugins()[0].apply).toBe('build')
  })
  it.each([
    ['VITE_RELEASE', () => vi.stubEnv('VITE_RELEASE', 'v-9')],
    ['the CI commit', () => vi.stubEnv('GITHUB_SHA', 'a'.repeat(40))],
    ['the local commit', () => undefined],
    ['the content, without git', noGit],
  ])('from %s: one tag in index.html, the same id in version.json', async (_name, set) => {
    set()
    const { tags, live } = await release()
    expect(tags).toHaveLength(1)
    expect(live).toBe(tags[0])
    expect(live).not.toBe('')
  })
  it('two CI builds of one commit give the same id, another commit another', async () => {
    vi.stubEnv('GITHUB_SHA', 'a'.repeat(40))
    const [first, second] = [await release(), await release()]
    expect(first.live).toBe('a'.repeat(40))
    expect(second.live).toBe(first.live)
    vi.stubEnv('GITHUB_SHA', 'b'.repeat(40))
    expect((await release()).live).not.toBe(first.live)
  })
  it('a local build of the same commit gives the id CI gives', async () => {
    expect((await release()).live).toBe(execSync('git rev-parse HEAD').toString().trim())
  })
  it('without git the id follows the content', async () => {
    noGit()
    const [first, same, other] = [await release(), await release(), await release('document.title = "two"')]
    expect(same.live).toBe(first.live)
    expect(other.live).not.toBe(first.live)
  })
})
