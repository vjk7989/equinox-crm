import { describe, expect, it } from 'vitest'
import { addDays, blankEmployee, createsLoop, defaultStructure, expiryState, isIsoDate, structureGross, toEmployeeDoc, validateEmployee, validatePrivate, type EmployeeForm, type PrivateForm } from './employeeForm'
import { DEFAULT_HR_SETTINGS } from './settings'

const EMPTY_PRIVATE: PrivateForm = { pan: '', aadhaar: '', uan: '', esiNo: '', bankHolder: '', bankName: '', account: '', ifsc: '', phone: '', address: '', dob: '', emergencyContact: '' }
const priv = (patch: Partial<PrivateForm>) => validatePrivate({ ...EMPTY_PRIVATE, ...patch })
const form = (patch: Partial<EmployeeForm> = {}): EmployeeForm => ({ ...blankEmployee(DEFAULT_HR_SETTINGS, '2026-12-01'), name: 'Ravi Kumar', ...patch })
const staff = [
  { id: 'E1', email: 'ravi@sterlitee.com', managerEmpId: 'E2' },
  { id: 'E2', email: 'priya@sterlitee.com', managerEmpId: 'E3' },
  { id: 'E3', email: 'dir@sterlitee.com' },
]

describe('validatePrivate', () => {
  it('all blank is fine (optional fields)', () => {
    expect(priv({})).toEqual({})
  })

  it.each(['ABCDE1234F', 'abcde1234f'])('PAN %s is valid', pan => {
    expect(priv({ pan })).toEqual({})
  })

  it.each(['ABCD1234F', 'ABCDE12345', 'ABCDE1234', '1BCDE1234F', 'ABCDE 1234F'])('PAN %s is rejected', pan => {
    expect(priv({ pan })).toEqual({ pan: 'PAN looks like ABCDE1234F' })
  })

  it.each(['123456789012', '1234 5678 9012'])('Aadhaar %s (12 digits) is valid', aadhaar => {
    expect(priv({ aadhaar })).toEqual({})
  })

  it.each(['12345678901', '1234567890123', '12345678901a'])('Aadhaar %s is rejected', aadhaar => {
    expect(priv({ aadhaar })).toEqual({ aadhaar: 'Aadhaar is 12 digits' })
  })

  it.each(['HDFC0001234', 'hdfc0001234', 'SBIN0ABC123'])('IFSC %s is valid', ifsc => {
    expect(priv({ ifsc })).toEqual({})
  })

  it.each(['HDFC1001234', 'HDFC000123', 'HDF00001234', 'HDFC00012345'])('IFSC %s is rejected', ifsc => {
    expect(priv({ ifsc })).toEqual({ ifsc: 'IFSC looks like HDFC0001234' })
  })

  it('UAN is exactly 12 digits', () => {
    expect(priv({ uan: '100200300400' })).toEqual({})
    expect(priv({ uan: '10020030040' })).toEqual({ uan: 'UAN is 12 digits' })
    expect(priv({ uan: '1002003004001' })).toEqual({ uan: 'UAN is 12 digits' })
  })

  it('account number 6 to 20 digits (spaces allowed)', () => {
    expect(priv({ account: '123456' })).toEqual({})
    expect(priv({ account: '1'.repeat(20) })).toEqual({})
    expect(priv({ account: '1234 5678 90' })).toEqual({})
    expect(priv({ account: '12345' })).toEqual({ account: 'Account number is 6 to 20 digits' })
    expect(priv({ account: '1'.repeat(21) })).toEqual({ account: 'Account number is 6 to 20 digits' })
  })

  it('date of birth must be a real date', () => {
    expect(priv({ dob: '1990-05-17' })).toEqual({})
    expect(priv({ dob: '17/05/1990' })).toEqual({ dob: 'Enter a valid date' })
    expect(priv({ dob: '1990-13-01' })).toEqual({ dob: 'Enter a valid date' })
  })

  it('reports several errors at once', () => {
    expect(Object.keys(priv({ pan: 'x', aadhaar: 'x', ifsc: 'x', uan: 'x' })).sort()).toEqual(['aadhaar', 'ifsc', 'pan', 'uan'])
  })
})

describe('isIsoDate', () => {
  it('accepts real dates including 29 Feb in a leap year', () => {
    expect(isIsoDate('2026-12-31')).toBe(true)
    expect(isIsoDate('2028-02-29')).toBe(true)
  })

  it('rejects wrong shapes and month 13', () => {
    expect(isIsoDate('2026-1-01')).toBe(false)
    expect(isIsoDate('2026-13-01')).toBe(false)
    expect(isIsoDate('')).toBe(false)
  })

  // Date.parse rolls 2026-02-30 over to 2 March instead of failing, so the shape check alone lets it through.
  it.each(['2026-02-30', '2026-02-29', '2026-04-31'])('rejects the impossible date %s', date => {
    expect(isIsoDate(date)).toBe(false)
  })
})

describe('validateEmployee', () => {
  it('a minimal valid form has no errors', () => {
    expect(validateEmployee(form(), 'NEW', staff, [])).toEqual({})
  })

  it('name and join date are required', () => {
    expect(validateEmployee(form({ name: '  ', joinDate: '' }), 'NEW', staff, [])).toEqual({ name: 'Name is required', joinDate: 'Join date is required' })
  })

  it('email must look valid', () => {
    expect(validateEmployee(form({ email: 'not-an-email' }), 'NEW', staff, [])).toEqual({ email: 'Enter a valid email' })
  })

  it('email must be unique across employees, case-insensitively', () => {
    expect(validateEmployee(form({ email: ' RAVI@sterlitee.com ' }), 'NEW', staff, [])).toEqual({ email: 'Another employee already uses this email' })
  })

  it('an employee keeps their own email when editing', () => {
    expect(validateEmployee(form({ email: 'ravi@sterlitee.com' }), 'E1', staff, [])).toEqual({})
  })

  it('crmName must be an existing CRM user', () => {
    expect(validateEmployee(form({ crmName: 'Ghost' }), 'NEW', staff, ['Ravi'])).toEqual({ crmName: 'No CRM user has this name' })
    expect(validateEmployee(form({ crmName: 'Ravi' }), 'NEW', staff, ['Ravi'])).toEqual({})
  })

  it('an employee cannot report to themselves', () => {
    expect(validateEmployee(form({ managerEmpId: 'E1' }), 'E1', staff, [])).toEqual({ managerEmpId: 'An employee cannot report to themselves' })
  })

  it('making the director report to the exec would create a loop', () => {
    expect(validateEmployee(form({ managerEmpId: 'E1' }), 'E3', staff, [])).toEqual({ managerEmpId: 'This would create a reporting loop' })
  })

  it.each([['0', true], ['730', true], ['', true], ['731', false], ['-1', false], ['1.5', false], ['abc', false]])('probation/notice days %p valid=%p', (value, valid) => {
    const errors = validateEmployee(form({ probationDays: value, noticeDays: value }), 'NEW', staff, [])
    expect(Object.keys(errors).length === 0).toBe(valid)
  })

  it('a malformed probation end date is rejected', () => {
    expect(validateEmployee(form({ probationEnd: '2026/06/01' }), 'NEW', staff, [])).toEqual({ probationEnd: 'Enter a valid date' })
  })

  it('an impossible join date (30 Feb) is rejected', () => {
    expect(validateEmployee(form({ joinDate: '2026-02-30' }), 'NEW', staff, [])).toEqual({ joinDate: 'Join date is required' })
  })
})

describe('createsLoop', () => {
  it('walking up from the chosen manager back to the employee is a loop', () => {
    expect(createsLoop('E3', 'E1', staff)).toBe(true)
  })

  it('a normal chain is not a loop', () => {
    expect(createsLoop('NEW', 'E1', staff)).toBe(false)
  })

  it('an unknown manager is not a loop', () => {
    expect(createsLoop('NEW', 'GONE', staff)).toBe(false)
  })

  it('an existing cycle above the employee stops the walk instead of spinning forever', () => {
    expect(createsLoop('NEW', 'X', [{ id: 'X', managerEmpId: 'Y' }, { id: 'Y', managerEmpId: 'X' }])).toBe(true)
  })

  it('a blank manager is never a loop', () => {
    expect(createsLoop('E1', '', staff)).toBe(false)
  })
})

describe('defaultStructure (basic 50% of gross, HRA 40% of basic, rest special)', () => {
  it('30,000 -> basic 15,000, HRA 6,000, special 9,000; EPF/PT/TDS on, ESI off', () => {
    expect(defaultStructure(30000, DEFAULT_HR_SETTINGS)).toEqual({ basic: 15000, hra: 6000, allowances: [{ name: 'Special allowance', amount: 9000 }], epf: true, esi: false, pt: true, tds: true })
  })

  it('odd gross 25,555 rounds and still adds up: 12,778 + 5,111 + 7,666', () => {
    const structure = defaultStructure(25555, DEFAULT_HR_SETTINGS)
    expect([structure.basic, structure.hra, structure.allowances[0]?.amount]).toEqual([12778, 5111, 7666])
    expect(structureGross(structure)).toBe(25555)
  })

  it('custom split: basic 100% and HRA 0% leaves no special allowance', () => {
    const structure = defaultStructure(20000, { ...DEFAULT_HR_SETTINGS, salaryDefaults: { basicPercent: 100, hraPercentOfBasic: 0 } })
    expect(structure).toMatchObject({ basic: 20000, hra: 0, allowances: [] })
  })

  it('gross 0 -> all zero, no allowance line', () => {
    expect(defaultStructure(0, DEFAULT_HR_SETTINGS)).toMatchObject({ basic: 0, hra: 0, allowances: [] })
  })
})

describe('toEmployeeDoc / blankEmployee', () => {
  it('blank form starts in probation with the first entity and new regime', () => {
    expect(blankEmployee(DEFAULT_HR_SETTINGS)).toMatchObject({ status: 'probation', entity: 'company', regime: 'new', joinDate: '' })
  })

  it('stores email lower-cased and overrides only when set; clears manager and shift to blank', () => {
    const docData = toEmployeeDoc(form({ email: ' Ravi@Sterlitee.COM ', probationDays: '', noticeDays: '0' }), '')
    expect(docData).toMatchObject({ name: 'Ravi Kumar', email: 'ravi@sterlitee.com', managerEmpId: '', managerEmail: '', shiftId: '', noticeDays: 0, status: 'probation', regime: 'new' })
    expect('probationDays' in docData).toBe(false)
    expect('crmName' in docData).toBe(false)
  })

  it('a chosen manager stores the manager email lower-cased', () => {
    expect(toEmployeeDoc(form({ managerEmpId: 'E2' }), 'Priya@Sterlitee.com')).toMatchObject({ managerEmpId: 'E2', managerEmail: 'priya@sterlitee.com' })
  })

  it('a blank email is not stored', () => {
    expect('email' in toEmployeeDoc(form({ email: '  ' }), '')).toBe(false)
  })
})

describe('addDays / expiryState', () => {
  it('addDays crosses month and year ends', () => {
    expect(addDays('2026-12-17', 15)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2026-12-17', -17)).toBe('2026-11-30')
  })

  it('expiry: none, expired yesterday, soon within 30 days (inclusive), ok after', () => {
    expect(expiryState(undefined, '2026-12-17')).toBe('none')
    expect(expiryState('2026-12-16', '2026-12-17')).toBe('expired')
    expect(expiryState('2026-12-17', '2026-12-17')).toBe('soon')
    expect(expiryState('2027-01-16', '2026-12-17')).toBe('soon')
    expect(expiryState('2027-01-17', '2026-12-17')).toBe('ok')
  })
})
