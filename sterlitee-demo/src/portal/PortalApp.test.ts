import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const app = read('./PortalApp.tsx')

describe('portal screen', () => {
  it('Pay online is shown but disabled', () => expect(app).toMatch(/<Button disabled>Pay online<\/Button>/))
  it('writes go through the service and design-change callables only', () => {
    const client = read('./portalClient.ts')
    expect(client).toContain("'serviceCreate'")
    expect(client).toContain("'designChangeRespond'")
    expect(client).not.toMatch(/setDoc|updateDoc|addDoc|deleteDoc/)
  })
  it('imports no staff UI', () => expect(app).not.toMatch(/from '\.\.\/(App|pages|crm|hr|gre)\b/))
  it('stays inside the 360 px layout: one column container with no fixed widths', () => {
    const css = read('./portal.css')
    expect(css).toMatch(/\.portal\{[^}]*max-width:960px/)
    expect(css).not.toMatch(/(?<!max-)(?<!min-)width:\d+px/)
  })
})

describe('main.tsx gate', () => {
  const main = read('../main.tsx')
  it('a portal token or #/portal renders the portal and never the staff app', () => {
    expect(main).toMatch(/portalToken \|\| isPortalHash\(hash\)\) return <Suspense fallback=\{null\}><PortalApp \/><\/Suspense>/)
    expect(main).toMatch(/<PortalGate><Root \/><\/PortalGate>/)
  })
})
