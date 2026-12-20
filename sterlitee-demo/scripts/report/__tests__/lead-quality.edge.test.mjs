import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { counts, isJunkName, isTypoEmail, leadQuality, toCsv } from '../lead-quality.mjs'

// Edge cases for RR-E8: typo domains, junk names, and no personal data on stdout or in the CSV.
const client = vi.hoisted(() => ({ leads: [], get: vi.fn(), list: vi.fn(), commit: vi.fn() }))
const written = vi.hoisted(() => ({ files: [] }))
vi.mock('../../migrate/lib.mjs', () => ({ createClient: () => ({ get: client.get, list: client.list, commit: client.commit }) }))
vi.mock('node:fs', async original => ({ ...(await original()), mkdirSync: vi.fn(), writeFileSync: vi.fn((file, content) => written.files.push({ file, content })) }))

const SCRIPT = fileURLToPath(new URL('../lead-quality.mjs', import.meta.url))
const PII_LEADS = [
  { id: 'L1', name: 'Ravi Kumar', phone: '+91 98450 11111', email: 'ravi.k@gamil.com' },
  { id: 'L2', name: 'Ravi Kumar', phoneKey: '9845011111', email: 'RAVI.K@gamil.com' },
  { id: 'L3', name: 'Meera Iyer', email: 'meera@gmial.com' },
  { id: 'L4', name: '😀😀', phone: '9000012345', email: 'x@yahooo.com' },
]
const SECRETS = ['Ravi', 'Kumar', 'Meera', 'Iyer', '98450', '9845011111', '11111', '9000012345', 'gamil', 'gmial', 'yahooo', '@', '😀']

describe('isTypoEmail edges', () => {
  it.each(['a@gamil.com', 'a@gmial.com', 'a@gmai.com', 'a@gnail.com', 'a@gmil.com', 'a@gmaill.com', 'a@gmail.co', 'a@gmail.con', 'a@gmail.cm', 'a@gamil.in', 'a@gmial.co', 'a@yaho.com', 'a@yahooo.com', 'a@yahoo.co', 'a@hotmal.com', 'a@hotmial.com', 'a@outlok.com', 'a@outloook.com'])('%s is a typo', email => expect(isTypoEmail(email)).toBe(true))

  it.each(['a@gmail.com', 'a@yahoo.com', 'a@yahoo.in', 'a@yahoo.co.in', 'a@outlook.com', 'a@hotmail.com', 'a@ymail.com', 'a@rediffmail.com', 'a@sterlitee.com', 'a@gmail.in'])('%s is not a typo', email => expect(isTypoEmail(email)).toBe(false))

  it('is case and whitespace insensitive', () => {
    expect(isTypoEmail('  Someone@GAMIL.COM ')).toBe(true)
    expect(isTypoEmail('A@GMAIL.COM')).toBe(false)
  })

  it('non-string, empty, and @-less values are not typos', () => {
    for (const value of [undefined, null, 42, {}, '', '   ', 'gamil.com', 'a@']) expect(isTypoEmail(value)).toBe(false)
  })
})

describe('isJunkName edges', () => {
  it.each(['🙏', '👍👍', '👨‍👩‍👧', '🇮🇳', '❤️', '😀 😀', '9876543210', '+91 98450 11111', '...', 'a', 'a.b.c', '---'])('%s is junk', name => expect(isJunkName(name)).toBe(true))

  it.each(['Asha Rao', 'Li', 'Dr. K. Murthy', "D'Souza", 'Ravi K', 'ರಮೇಶ್'])('%s is not junk', name => expect(isJunkName(name)).toBe(false))

  it('a name with a real word and an emoji is flagged (pictographic rule)', () => expect(isJunkName('Ravi 🙏')).toBe(true))

  it('missing names are not junk (no_phone/other rules cover them)', () => {
    for (const value of [undefined, null, 7, '', '   ']) expect(isJunkName(value)).toBe(false)
  })

  // Devanagari vowel signs are marks (\p{M}), not letters, so "two consecutive letters" fails on short real names.
  it.each(['राम', 'सीता', 'गीता'])('real Devanagari name %s is not junk', name => expect(isJunkName(name)).toBe(false))
})

describe('leadQuality edges', () => {
  it('empty input gives no rows and an empty CSV body', () => {
    expect(leadQuality([])).toEqual([])
    expect(toCsv([])).toBe('rule,id\n')
    expect(counts([])).toEqual({})
  })

  it('archived as 1 is skipped like archived true; archived "true" string is not', () => {
    const rows = leadQuality([{ id: 'A', name: '😀', archived: 1 }, { id: 'B', name: '😀', archived: true }, { id: 'C', name: '😀', archived: 'true' }])
    expect(rows.filter(row => row.rule === 'junk_name').map(row => row.id)).toEqual(['C'])
  })

  it('phone formats with country code group with a bare 10-digit phoneKey', () => {
    const rows = leadQuality([{ id: 'A', phone: '+91-98450-11111', name: 'A A' }, { id: 'B', phoneKey: '9845011111', name: 'B B' }])
    expect(rows.filter(row => row.rule === 'same_phone').map(row => row.id).sort()).toEqual(['A', 'B'])
  })

  it('a phone of only symbols counts as no phone', () => {
    expect(leadQuality([{ id: 'A', name: 'Asha', phone: '+-()' }]).map(row => row.rule)).toContain('no_phone')
  })

  it('same name differing only in case and punctuation groups when one copy has no phone', () => {
    const rows = leadQuality([{ id: 'A', name: 'Ravi  Kumar.', phone: '9000000001' }, { id: 'B', name: 'ravi kumar' }])
    expect(rows.filter(row => row.rule === 'same_name_no_phone').map(row => row.id).sort()).toEqual(['A', 'B'])
  })

  it('same name where both copies have phones is not flagged by name', () => {
    const rows = leadQuality([{ id: 'A', name: 'Ravi Kumar', phone: '9000000001' }, { id: 'B', name: 'Ravi Kumar', phone: '9000000002' }])
    expect(rows.some(row => row.rule === 'same_name_no_phone')).toBe(false)
  })

  it('rows and CSV carry only rule and id', () => {
    const rows = leadQuality(PII_LEADS)
    for (const row of rows) expect(Object.keys(row).sort()).toEqual(['id', 'rule'])
    const csv = toCsv(rows)
    for (const secret of SECRETS) expect(csv).not.toContain(secret)
  })
})

describe('lead-quality.mjs run: stdout has counts only and nothing is written to Firestore', () => {
  const originalArgv = process.argv[1]
  afterEach(() => { process.argv[1] = originalArgv; vi.restoreAllMocks() })

  it('prints one JSON line of counts with no names, phones or emails, and only lists crm_leads', async () => {
    client.list.mockResolvedValue(PII_LEADS.map(({ id, ...data }) => ({ id, data })))
    const logs = []
    for (const method of ['log', 'info', 'warn', 'error']) vi.spyOn(console, method).mockImplementation((...args) => logs.push(args.map(String).join(' ')))
    process.argv[1] = SCRIPT
    vi.resetModules()
    await import('../lead-quality.mjs')
    expect(client.list).toHaveBeenCalledTimes(1)
    expect(client.list.mock.calls[0][0]).toBe('crm_leads')
    expect(client.commit).not.toHaveBeenCalled()
    expect(client.get).not.toHaveBeenCalled()
    expect(logs).toHaveLength(1)
    const { file, ...summary } = JSON.parse(logs[0])
    expect(summary).toEqual({ leads: 4, same_phone: 2, same_email: 2, typo_email: 4, junk_name: 1, no_phone: 1 })
    const output = logs[0].replace(JSON.stringify(file).slice(1, -1), '')
    for (const secret of SECRETS) expect(output).not.toContain(secret)
    expect(written.files).toHaveLength(1)
    expect(written.files[0].file).toMatch(/[\\/]migrate[\\/]reports[\\/]lead-quality-[\dT-]+Z\.csv$/)
    for (const secret of SECRETS) expect(written.files[0].content).not.toContain(secret)
  })
})
