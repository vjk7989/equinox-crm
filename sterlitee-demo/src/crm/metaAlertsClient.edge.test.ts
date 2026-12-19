import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { actionLabel, changeText, istTime, kindLabel, newestFirst, parseAlert, parseAudit, resultKind, resultLabel, rupees, sourceLabel, toIso, valueText } from './metaAlertsClient'

vi.mock('firebase/firestore', () => ({ collection: vi.fn(), doc: vi.fn(), limit: vi.fn(), onSnapshot: vi.fn(), orderBy: vi.fn(), query: vi.fn(), updateDoc: vi.fn(), where: vi.fn() }))
vi.mock('../firebase', () => ({ db: {} }))

const { notificationHash, notificationLabel, parseNotification } = await import('./notifications')

const audit = (data: Record<string, unknown>) => parseAudit('x', data)

describe('toIso: every shape of "at"', () => {
  it('reads a Firestore Timestamp through toDate()', () => {
    expect(toIso({ toDate: () => new Date('2026-12-19T10:00:00.000Z') })).toBe('2026-12-19T10:00:00.000Z')
  })
  it('reads a plain {seconds, nanoseconds} object', () => {
    expect(toIso({ seconds: 1_766_138_400, nanoseconds: 500_000_000 })).toBe(new Date(1_766_138_400_000).toISOString())
  })
  it('keeps an ISO string and turns a number of milliseconds into ISO', () => {
    expect(toIso('2026-12-19T10:00:00.000Z')).toBe('2026-12-19T10:00:00.000Z')
    expect(toIso(0)).toBe('1970-01-01T00:00:00.000Z')
  })
  it('gives empty for null, undefined, NaN, Infinity, huge numbers, booleans, arrays and objects without time', () => {
    for (const value of [null, undefined, NaN, Infinity, 1e20, true, [], {}, { seconds: '12' }, { toDate: () => new Date('nope') }]) expect(toIso(value)).toBe('')
  })
  it('gives empty for an empty string', () => {
    expect(toIso('')).toBe('')
  })
  // BUG metaAlertsClient.ts:8 passes any string through, so a garbage "at" is not treated as missing.
  it('gives empty for a garbage string', () => {
    expect(toIso('not a date')).toBe('')
  })
  // BUG metaAlertsClient.ts:8 keeps offset strings as written, so newestFirst compares them as text.
  it('normalises an ISO string with an offset to UTC', () => {
    expect(toIso('2026-12-19T23:00:00+05:30')).toBe('2026-12-19T17:30:00.000Z')
  })
})

describe('parseAlert / parseAudit with missing or odd fields', () => {
  it('an empty alert doc parses to safe defaults', () => {
    expect(parseAlert('a', {})).toMatchObject({ id: 'a', at: '', kind: '', campaignId: '', value: 0, threshold: 0, text: '', autoPaused: false })
  })
  it('missing kind gets the neutral "Alert" label; missing value and threshold read as ₹0', () => {
    const row = parseAlert('a', { text: 'x' })
    expect(kindLabel(row.kind)).toBe('Alert')
    expect(valueText(row)).toBe('₹0 vs ₹0')
  })
  it('unknown kind passes through as text and never crashes, prototype keys included', () => {
    expect(kindLabel('budget-burn')).toBe('budget-burn')
    for (const kind of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) expect(kindLabel(kind)).toBe(kind)
  })
  it('a non-string kind (number, object) is dropped to the neutral label', () => {
    expect(kindLabel(parseAlert('a', { kind: 42 }).kind)).toBe('Alert')
    expect(kindLabel(parseAlert('a', { kind: { x: 1 } }).kind)).toBe('Alert')
  })
  it('a number stored as a string reads as 0 (server always writes numbers)', () => {
    expect(parseAlert('a', { value: '1500', threshold: '3000' })).toMatchObject({ value: 0, threshold: 0 })
  })
  it('autoPaused is true only for boolean true', () => {
    for (const flag of ['true', 1, 'yes', null]) expect(parseAlert('a', { autoPaused: flag }).autoPaused).toBe(false)
    expect(parseAlert('a', { autoPaused: true }).autoPaused).toBe(true)
  })
  it('parseAudit falls back to objectId when objectName is empty and keeps before/after raw', () => {
    const row = audit({ objectName: '', objectId: '120', before: { daily: 1 }, after: null })
    expect(row.objectName).toBe('120')
    expect(row.before).toEqual({ daily: 1 })
    expect(row.after).toBeNull()
  })
})

describe('rupees', () => {
  it('formats 0, sub-paise and 1e9 in Indian grouping', () => {
    expect(rupees(0)).toBe('₹0')
    expect(rupees(0.005)).toBe('₹0')
    expect(rupees(0.5)).toBe('₹1')
    expect(rupees(1e9)).toBe('₹1,00,00,00,000')
  })
  it('a numeric string still formats (Math.round coerces it)', () => {
    expect(rupees('1500' as unknown as number)).toBe('₹1,500')
  })
  // BUG metaAlertsClient.ts:26: no finite check, so a NaN that reaches it (e.g. a NaN budget in changeText) shows "₹NaN".
  it('never shows NaN', () => {
    expect(rupees(NaN)).not.toContain('NaN')
  })
  // Low-severity BUG metaAlertsClient.ts:26: the sign lands after the symbol.
  it('puts the minus sign before the rupee symbol', () => {
    expect(rupees(-500)).toBe('-₹500')
  })
})

describe('istTime: midnight IST boundary', () => {
  it('18:29:59Z is still 19 Dec, 11:59 pm IST', () => {
    expect(istTime('2026-12-19T18:29:59Z')).toMatch(/^19 Dec,?\s11:59\spm$/i)
  })
  it('18:30:00Z is already 20 Dec, 12:00 am IST', () => {
    expect(istTime('2026-12-19T18:30:00Z')).toMatch(/^20 Dec,?\s12:00\sam$/i)
  })
  it('empty and invalid input give empty', () => {
    expect(istTime('')).toBe('')
    expect(istTime('garbage')).toBe('')
  })
  it('works on the output of every toIso shape', () => {
    expect(istTime(toIso({ seconds: Date.parse('2026-12-19T18:30:00Z') / 1000 }))).toMatch(/^20 Dec/)
    expect(istTime(toIso(null))).toBe('')
  })
})

describe('changeText: before → after', () => {
  it('status values show as written', () => {
    expect(changeText(audit({ action: 'status:status', before: 'ACTIVE', after: 'PAUSED' }))).toBe('Status: ACTIVE → PAUSED')
  })
  it('budget values show in rupees for both budget fields', () => {
    expect(changeText(audit({ action: 'budget:daily_budget', before: 1000, after: 150000 }))).toBe('Daily budget: ₹1,000 → ₹1,50,000')
    expect(changeText(audit({ action: 'budget:lifetime_budget', before: 0, after: 2500.4 }))).toBe('Lifetime budget: ₹0 → ₹2,500')
  })
  it('undefined, null or empty on either side shows a dash', () => {
    expect(changeText(audit({ action: 'status:status', before: null, after: 'PAUSED' }))).toBe('Status: - → PAUSED')
    expect(changeText(audit({ action: 'budget:daily_budget', before: 1000 }))).toBe('Daily budget: ₹1,000 → -')
    expect(changeText(audit({ action: 'status:status', before: '', after: null }))).toBe('Status: - → -')
  })
  it('both sides undefined shows only the label', () => {
    expect(changeText(audit({ action: 'publish:status' }))).toBe('Publish')
  })
  it('objects and arrays never show [object Object]', () => {
    const text = changeText(audit({ action: 'archiveForm', before: { status: 'ACTIVE' }, after: [1, 2] }))
    expect(text).not.toContain('[object')
    expect(changeText(audit({ action: 'budget:daily_budget', before: { daily: 1 }, after: { daily: 2 } }))).not.toContain('[object')
  })
  it('a budget sent as a string is shown as text, not rupees', () => {
    expect(changeText(audit({ action: 'budget:daily_budget', before: '1000', after: 1500 }))).toBe('Daily budget: 1000 → ₹1,500')
  })
  it('booleans and zero are shown, not dashed', () => {
    expect(changeText(audit({ action: 'x', before: false, after: 0 }))).toBe('x: false → 0')
  })
  it('unknown action passes through; empty action with no values is empty', () => {
    expect(actionLabel('createForm')).toBe('createForm')
    expect(changeText(audit({}))).toBe('')
  })
  // BUG metaAlertsClient.ts:45: refused/stale budget changes are audited with action 'setBudget'
  // (functions/src/metaCampaigns.ts:153, :205-206) in rupees, but isBudget only matches '*_budget'.
  it('setBudget audit rows show rupees', () => {
    expect(changeText(audit({ action: 'setBudget', before: 1000, after: 1500 }))).toContain('₹1,000 → ₹1,500')
  })
  it('setSpendCap audit rows show rupees', () => {
    expect(changeText(audit({ action: 'setSpendCap', before: 50000, after: 60000 }))).toContain('₹50,000 → ₹60,000')
  })
  // BUG metaAlertsClient.ts:44: NaN is typeof number, so it reaches rupees().
  it('a NaN budget does not show ₹NaN', () => {
    expect(changeText(audit({ action: 'budget:daily_budget', before: NaN, after: 10 }))).not.toContain('NaN')
  })
})

describe('newestFirst', () => {
  it('newest first; missing at sorts last', () => {
    const rows = [{ id: 'none', at: '' }, { id: 'old', at: '2026-12-18T00:00:00.000Z' }, { id: 'new', at: '2026-12-19T00:00:00.000Z' }]
    expect(newestFirst(rows).map(r => r.id)).toEqual(['new', 'old', 'none'])
  })
  it('equal at values keep their incoming order and the input is not mutated', () => {
    const rows = [{ id: 'a', at: '2026-12-19T00:00:00.000Z' }, { id: 'b', at: '2026-12-19T00:00:00.000Z' }, { id: 'c', at: '2026-12-19T00:00:00.000Z' }]
    expect(newestFirst(rows).map(r => r.id)).toEqual(['a', 'b', 'c'])
    expect(rows.map(r => r.id)).toEqual(['a', 'b', 'c'])
  })
  it('empty list stays empty', () => {
    expect(newestFirst([])).toEqual([])
  })
  it('parsed rows with null, garbage-object and Timestamp at: missing ones last', () => {
    const rows = [parseAlert('n', { at: null }), parseAlert('o', { at: {} }), parseAlert('t', { at: { toDate: () => new Date('2026-12-19T00:00:00Z') } })]
    expect(newestFirst(rows).map(r => r.id)[0]).toBe('t')
  })
  // BUG metaAlertsClient.ts:8 + :62: a garbage string "at" is kept and sorts above real times.
  it('a garbage string at sorts last like a missing one', () => {
    const rows = [parseAlert('bad', { at: 'not a date' }), parseAlert('good', { at: '2026-12-19T00:00:00.000Z' })]
    expect(newestFirst(rows).map(r => r.id)).toEqual(['good', 'bad'])
  })
  // BUG same root: '+05:30' strings compare as text, so 23:00+05:30 (17:30Z) beats 18:00Z.
  it('mixed offset strings sort by real time', () => {
    const rows = [parseAlert('ist', { at: '2026-12-19T23:00:00+05:30' }), parseAlert('utc', { at: '2026-12-19T18:00:00.000Z' })]
    expect(newestFirst(rows).map(r => r.id)).toEqual(['utc', 'ist'])
  })
})

describe('hostile text stays plain data', () => {
  it('HTML, a 100k string and RTL override survive parsing untouched', () => {
    const html = '<script>alert(1)</script><img src=x onerror=alert(1)>'
    const long = 'A'.repeat(100_000)
    const rtl = '\u202Egnp.exe\u202C مرحبا'
    expect(parseAlert('a', { text: html, campaignId: rtl }).text).toBe(html)
    expect(parseAlert('a', { text: long }).text).toHaveLength(100_000)
    expect(parseAlert('a', { campaignId: rtl }).campaignId).toBe(rtl)
    expect(parseAudit('a', { by: html, objectName: rtl, error: long })).toMatchObject({ by: html, objectName: rtl, error: long })
  })
  it('hostile before/after and kind stay text in labels', () => {
    expect(changeText(audit({ action: 'status:status', before: '<b>x</b>', after: '\u202E' }))).toBe('Status: <b>x</b> → \u202E')
    expect(kindLabel('<img src=x>')).toBe('<img src=x>')
  })
  it('MetaAlerts.tsx renders through JSX text only (no dangerouslySetInnerHTML)', () => {
    expect(readFileSync(new URL('../pages/MetaAlerts.tsx', import.meta.url), 'utf8')).not.toContain('dangerouslySetInnerHTML')
  })
})

describe('source labels', () => {
  it('user / approval / auto-pause / unknown / empty', () => {
    expect(sourceLabel('user')).toBe('Person')
    expect(sourceLabel('approval')).toBe('Approval')
    expect(sourceLabel('auto-pause')).toBe('Auto-pause')
    expect(sourceLabel('cron')).toBe('cron')
    expect(sourceLabel('')).toBe('-')
    expect(sourceLabel('__proto__')).toBe('__proto__')
  })
})

describe('result chips never show success for an unknown result', () => {
  it('only exact "ok" is green', () => {
    for (const result of ['', 'OK', ' ok', 'okay', 'applied', 'published', 'unchanged', 'stale', 'pending-approval', '__proto__']) expect(resultKind(result)).not.toBe('ok')
    expect(resultKind('ok')).toBe('ok')
  })
  it('only exact "error" is red; unknowns are orange', () => {
    expect(resultKind('error')).toBe('bad')
    expect(resultKind('ERROR')).toBe('warn')
  })
  it('unknown labels pass through and never read "Done"', () => {
    expect(resultLabel('applied')).toBe('applied')
    expect(resultLabel('')).toBe('-')
    expect(resultLabel('stale')).toBe('Out of date')
    expect(resultLabel('error')).toBe('Failed')
    for (const result of ['OK', 'done', 'applied', 'constructor']) expect(resultLabel(result)).not.toBe('Done')
  })
})

describe('meta notifications', () => {
  // The spend alert now deep-links to the Alerts tab (notifications.ts:11, matching notifications.test.ts).
  it('both kinds have labels and open the Meta page, even when a leadId is present', () => {
    expect(notificationLabel(parseNotification('a', { kind: 'meta_spend_alert' }))).toBe('Meta spend alert')
    expect(notificationLabel(parseNotification('b', { kind: 'meta_change_applied' }))).toBe('Meta change')
    expect(notificationHash(parseNotification('a', { kind: 'meta_spend_alert', leadId: 'L1' }))).toBe('#/meta/alerts')
    expect(notificationHash(parseNotification('b', { kind: 'meta_change_applied', leadId: 'L1' }))).toBe('#/meta')
  })
  it('near-miss kinds do not open #/meta and get no label', () => {
    for (const kind of ['META_SPEND_ALERT', 'meta_spend_alert ', 'meta_', '']) {
      expect(notificationHash(parseNotification('c', { kind }))).not.toBe('#/meta')
      expect(notificationLabel(parseNotification('c', { kind }))).toBe('')
    }
  })
})
