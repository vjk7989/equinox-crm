import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ROLES, scopeRows } from './auth/roles'

// QA-04 visit form lead picker and QA-05 schedule step wiring. LeadPicker/NewModal are not exported,
// so the search filter is lifted from source and run, and the wiring is checked on source text.
const app = readFileSync(fileURLToPath(new URL('./App.tsx', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
type Row = Record<string, any>

const matchesExpr = app.match(/const matches = picked \|\| !needle \? \[\] : (.+)\n/)?.[1] ?? ''
const search = (leads: Row[], typed: string): Row[] => {
  const needle = typed.trim().toLowerCase()
  return needle ? (new Function('leads', 'needle', `return ${matchesExpr}`)(leads, needle) as Row[]) : []
}
const leads: Row[] = [
  { id: 'L-1', name: 'Asha Rao', phone: '+91 98765 43210', source: 'web', exec: 'Ravi' },
  { id: 'L-2', name: 'Bina', phone: '9123456789', exec: 'Meera' },
  { id: 'L-3', name: 'asha k', phone: '', exec: 'Ravi' },
]

describe('QA-04 lead search', () => {
  it('search expression is found in App.tsx', () => expect(matchesExpr).toMatch(/leads\.filter/))
  it('matches by name case-insensitively', () => expect(search(leads, 'ASHA').map(l => l.id)).toEqual(['L-1', 'L-3']))
  it('matches by phone fragment', () => expect(search(leads, '91234').map(l => l.id)).toEqual(['L-2']))
  it('leading/trailing spaces in the query are ignored', () => expect(search(leads, '  bina  ').map(l => l.id)).toEqual(['L-2']))
  it('blank query lists nothing', () => {
    expect(search(leads, '')).toEqual([])
    expect(search(leads, '   ')).toEqual([])
  })
  it('lead with missing name/phone does not throw', () => expect(() => search([{ id: 'x' }], 'a')).not.toThrow())
  it('caps results at 8', () => expect(search(Array.from({ length: 12 }, (_, i) => ({ id: 'L' + i, name: 'Same' })), 'same')).toHaveLength(8))
  it('+91 typed with a stored +91 phone matches', () => expect(search(leads, '+91 98765').map(l => l.id)).toEqual(['L-1']))
  it('plain 10 digits find a lead stored as "+91 98765 43210"', () => expect(search(leads, '9876543210').map(l => l.id)).toEqual(['L-1']))
  it('"+91 91234 56789" finds a lead stored as plain 9123456789', () => expect(search(leads, '+91 91234 56789').map(l => l.id)).toEqual(['L-2']))
})

describe('QA-04 lead list is role-scoped and non-archived', () => {
  it('ObjectView receives leads scoped by role', () => expect(app).toMatch(/leads=\{scopeRows\(role, 'leads', store\.leads\)\}/))
  it('store.leads drops archived leads', () => expect(app).toMatch(/leads: everything\.leads\.filter\(lead => !isArchived\(lead\)\)/))
  it('NewModal gets those leads', () => expect(app).toMatch(/<NewModal cfg=\{cfg\}[^\n]*leads=\{leads\}/))
  it('an executive sees only own leads in the picker source', () => {
    const exec = { ...ROLES.find(r => r.id === 'executive')!, person: 'Ravi' }
    expect(scopeRows(exec, 'leads', leads).map(l => l.id)).toEqual(['L-1', 'L-3'])
  })
  it('an executive with a blank person sees no leads (not unassigned ones)', () => {
    const exec = { ...ROLES.find(r => r.id === 'executive')!, person: '' }
    expect(scopeRows(exec, 'leads', [...leads, { id: 'L-4', name: 'Nobody', exec: '' }])).toEqual([])
  })
  it('admin sees every lead', () => expect(scopeRows(ROLES.find(r => r.id === 'admin')!, 'leads', leads)).toHaveLength(3))
})

describe('QA-04 save rules', () => {
  it('visit validation requires a picked lead id', () => expect(app).toMatch(/if \(cfg\.id === 'visits'\) \{\n\s*if \(!String\(v\.leadId \?\? ''\)\.trim\(\)\) bad\('lead', 'Lead is required'\)/))
  it('typing in the search clears the picked id (so stale picks cannot save)', () => expect(app).toMatch(/onSearch=\{text => setV\(\{ \.\.\.v, lead: text, leadId: '' \}\)\}/))
  it('picking stores leadId and the lead name', () => expect(app).toMatch(/setV\(\{ \.\.\.v, leadId: lead\.id, lead: lead\.name/))
  it('saved visit row carries leadId', () => expect(app).toMatch(/cfg\.id === 'visits' \? \{ leadId: String\(v\.leadId\) \}/))
  it('picked lead shows phone and source read-only (text, not inputs)', () => expect(app).toMatch(/\{picked && <small className="muted">Phone \{String\(picked\.phone \|\| '–'\)\}\{picked\.source \? ` · Source /))
  it('old visits with only lead text still display (title is the lead text)', () => expect(app).toMatch(/id: 'visits'[^\n]*titleKey: 'lead'/))
})

describe('QA-05 schedule step after a schedulesVisit status', () => {
  const savePending = app.slice(app.indexOf('const savePending = async'), app.indexOf('const roleOf ='))
  it('opens the site-visit schedule step when the status is flagged and no open visit exists', () => {
    expect(savePending).toMatch(/schedulesVisit && !hasOpenVisit\(pending\.record, store\.visits\)\) \{ setScheduling\(\{ lead: pending\.record, kind: 'site_visit' \}\)/)
  })
  it('the status change is applied before the schedule step (cancel keeps the status)', () => {
    expect(savePending.indexOf('applyStatusChange')).toBeGreaterThan(-1)
    expect(savePending.indexOf('applyStatusChange')).toBeLessThan(savePending.indexOf('setScheduling'))
  })
  it('cancelling the status-triggered schedule says "No visit scheduled yet"', () => {
    expect(app).toMatch(/onClose=\{\(\) => \{ if \(scheduling\.kind\) notify\('No visit scheduled yet'\); setScheduling\(null\) \}\}/)
  })
  it('the after-new-lead schedule prompt has no kind, so its cancel stays silent', () => expect(app).toMatch(/setScheduling\(\{ lead: row \}\)/))
  it('deal stage handling runs only for deals, not as the else of the lead schedule check', () => {
    expect(savePending).not.toMatch(/setScheduling\([^\n]*\}\s*\n\s*else await applyStageChange/)
  })
})
