import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// The script exports nothing and runs main() on load, so it is driven as a child process.
// fetch is replaced through a --import preload; nothing reaches Graph or Firestore.
const SCRIPT = fileURLToPath(new URL('../meta-backfill.mjs', import.meta.url))
const TOKEN = 'EAAG-secret-token-777'

const preload = (pagesJson, status = 200) => 'data:text/javascript,' + encodeURIComponent(`
  const pages = ${pagesJson};
  let i = 0;
  globalThis.fetch = async url => {
    const u = new URL(url);
    process.stderr.write('FETCH ' + u.pathname + ' ' + u.searchParams.get('filtering') + '\\n');
    const body = pages[Math.min(i++, pages.length - 1)];
    return { ok: ${status} < 400, status: ${status}, json: async () => body, text: async () => JSON.stringify(body) };
  };
`)

const run = (args, { token = TOKEN, pages = '[{"data":[]}]', status = 200 } = {}) => {
  const env = { ...process.env }
  delete env.META_PAGE_TOKEN
  if (token !== null) env.META_PAGE_TOKEN = token
  const result = spawnSync(process.execPath, ['--import', preload(pages, status), SCRIPT, ...args], { env, encoding: 'utf8', timeout: 30_000 })
  return { code: result.status, out: result.stdout + result.stderr }
}

describe('meta-backfill argument parsing', () => {
  it.each([
    ['no arguments', []],
    ['form only', ['--form=123']],
    ['since only', ['--since=2026-01-01']],
    ['non-numeric form', ['--form=abc', '--since=2026-01-01']],
    ['empty form', ['--form=', '--since=2026-01-01']],
    ['bad date format', ['--form=123', '--since=01-01-2026']],
    ['impossible month', ['--form=123', '--since=2026-13-01']],
    ['flag with a space instead of =', ['--form', '123', '--since=2026-01-01']],
  ])('%s → exit 1 with usage, no fetch', (_label, args) => {
    const { code, out } = run(args)
    expect(code).toBe(1)
    expect(out).toContain('Usage:')
    expect(out).not.toContain('FETCH')
  })

  it('an unknown option is refused and the token is scrubbed even if it was pasted on the command line', () => {
    const { code, out } = run([`--token=${TOKEN}`, '--form=123', '--since=2026-01-01'])
    expect(code).toBe(1)
    expect(out).toContain('Unknown option')
    expect(out).not.toContain(TOKEN)
  })

  it('valid arguments without META_PAGE_TOKEN → exit 1 before any fetch', () => {
    const { code, out } = run(['--form=123', '--since=2026-01-01'], { token: null })
    expect(code).toBe(1)
    expect(out).toContain('META_PAGE_TOKEN')
    expect(out).not.toContain('FETCH')
  })
})

describe('meta-backfill dry run', () => {
  it('is the default: counts leads across pages and writes nothing', () => {
    const pages = JSON.stringify([
      { data: [{ id: '1' }, { id: '2' }], paging: { next: 'https://graph.facebook.com/v23.0/123/leads?after=x&access_token=' + TOKEN } },
      { data: [{ id: '3' }] },
    ])
    const { code, out } = run(['--form=123', '--since=2026-01-01'], { pages })
    expect(code).toBe(0)
    expect(out).toContain('Dry run (add --apply to write) {"seen":3}')
    expect(out.match(/FETCH/g)).toHaveLength(2)
    expect(out).not.toContain(TOKEN)
  })

  it('queries the form leads with the since date at IST midnight and the shared Graph version', () => {
    const { out } = run(['--form=123', '--since=2026-01-01'])
    const since = Math.floor(Date.parse('2026-01-01T00:00:00+05:30') / 1000)
    // The script keeps its own copy of the version; it must match the functions constant.
    const lib = readFileSync(fileURLToPath(new URL('../../../functions/src/metaSettings.ts', import.meta.url)), 'utf8')
    const version = lib.match(/GRAPH_VERSION = '([^']+)'/)?.[1]
    expect(version).toBeTruthy()
    expect(out).toContain(`FETCH /${version}/123/leads `)
    expect(out).toContain(`"value":${since - 1}`)
  })

  it('a Graph error that echoes the token is printed scrubbed, exit 1', () => {
    const { code, out } = run(['--form=123', '--since=2026-01-01'], { pages: JSON.stringify([{ error: { message: `bad token ${TOKEN}` } }]), status: 400 })
    expect(code).toBe(1)
    expect(out).toContain('Graph API 400: bad token ***')
    expect(out).not.toContain(TOKEN)
  })
})
