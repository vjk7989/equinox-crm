import { describe, expect, it } from 'vitest'
import { phoneKey as serverPhoneKey } from '../../functions/src/leadIntake'
import { fromFields } from '../migrate/lib.mjs'
import { buildPlan, phoneKey } from '../migrate/m22-phone-keys.mjs'

const row = (id, data) => ({ id, data, updateTime: `t-${id}` })

describe('m22 phone keys', () => {
  it('normalises as the server does', () => {
    for (const raw of ['+91 98765-43210', '098765 43210', '12345', '', 'n/a']) expect(phoneKey(raw)).toBe(serverPhoneKey(raw))
  })

  it('writes only the keys that are missing or wrong, guarded by the read time', () => {
    const { report, writes } = buildPlan({ leads: [
      row('a', { phone: '+91 98765 43210', altPhone: '91234 56780', source: 'Website' }),
      row('b', { phone: '9876543210', phoneKey: '111', altPhoneKey: '222', firstSource: 'Walk-in', source: 'Walk-in' }),
      row('c', { phone: '9876543210', phoneKey: '9876543210' }),
      row('d', { name: 'No phone' }),
    ] })
    expect(writes.map(write => [write.update.name.split('/').pop(), write.updateMask.fieldPaths, fromFields(write.update.fields), write.currentDocument])).toEqual([
      ['a', ['phoneKey', 'altPhoneKey'], { phoneKey: '9876543210', altPhoneKey: '9123456780' }, { updateTime: 't-a' }],
      ['b', ['phoneKey', 'altPhoneKey'], { phoneKey: '9876543210', altPhoneKey: '' }, { updateTime: 't-b' }],
    ])
    expect(report).toEqual({ scanned: 4, leadsToFix: 2, phoneKey: { missing: 1, wrong: 1 }, altPhoneKey: { missing: 1, wrong: 1 }, triggerWillStampFirstSource: 1 })
  })

  it('plans nothing on a second pass', () => {
    const leads = [row('a', { phone: '98765 43210', phoneKey: '9876543210', altPhone: '91234 56780', altPhoneKey: '9123456780' })]
    expect(buildPlan({ leads }).writes).toEqual([])
  })
})
