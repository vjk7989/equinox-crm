import { describe, expect, it } from 'vitest'
import { hrParam } from './HrRouter'

describe('hrParam', () => {
  it('keeps the employee id and its tab so deep links open that tab', () => {
    expect(hrParam('hr-employees/emp1/salary')).toBe('emp1/salary')
    expect(hrParam('hr-employees/emp1')).toBe('emp1')
    expect(hrParam('hr-attendance')).toBe('')
  })
})
