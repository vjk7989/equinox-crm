import { describe, expect, it } from 'vitest'
import { counts, isJunkName, isTypoEmail, leadQuality, toCsv } from '../lead-quality.mjs'

describe('lead-quality rules', () => {
  it('flags typo email domains but not real ones', () => {
    for (const email of ['a@gamil.com', 'a@gmial.com', 'a@gmai.com', 'a@gnail.com', 'a@yahooo.com', 'a@hotmal.com', 'a@outlok.com', 'a@gmail.co']) expect(isTypoEmail(email)).toBe(true)
    for (const email of ['a@gmail.com', 'a@yahoo.com', 'a@outlook.com', 'a@hotmail.com', '', 'nope']) expect(isTypoEmail(email)).toBe(false)
  })
  it('flags junk names', () => {
    for (const name of ['😀😀', '12345', 'a b c', '.']) expect(isJunkName(name)).toBe(true)
    for (const name of ['Asha Rao', 'Li', '']) expect(isJunkName(name)).toBe(false)
  })
  it('finds duplicates, missing phones and skips archived leads', () => {
    const leads = [
      { id: 'A', name: 'Ravi Kumar', phoneKey: '9000000001', email: 'x@gmail.com' },
      { id: 'B', name: 'Ravi Kumar', phone: '+91 90000 00001', email: 'X@gmail.com' },
      { id: 'C', name: 'Meera Rao', email: 'm@gamil.com' },
      { id: 'D', name: 'Meera Rao', phone: '9000000002' },
      { id: 'E', name: 'Ravi Kumar', phoneKey: '9000000001', archived: true },
    ]
    const rows = leadQuality(leads)
    const ids = rule => rows.filter(row => row.rule === rule).map(row => row.id).sort()
    expect(ids('same_phone')).toEqual(['A', 'B'])
    expect(ids('same_email')).toEqual(['A', 'B'])
    expect(ids('same_name_no_phone')).toEqual(['C', 'D'])
    expect(ids('no_phone')).toEqual(['C'])
    expect(ids('typo_email')).toEqual(['C'])
    expect(counts(rows).same_phone).toBe(2)
  })
  it('csv has ids and rules only', () => expect(toCsv([{ rule: 'no_phone', id: 'L1' }])).toBe('rule,id\nno_phone,L1\n'))
})
