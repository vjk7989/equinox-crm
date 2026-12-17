import type { Employee, HrSettings, Shift } from './types'

// Effective policy: the employee's own value wins, then the role default, then the global default.
export const effectiveShiftId = (employee: Pick<Employee, 'shiftId'>, crmRoleId: string | undefined, settings: Pick<HrSettings, 'roleShiftDefaults' | 'defaultShiftId'>): string =>
  employee.shiftId || (crmRoleId ? settings.roleShiftDefaults[crmRoleId] : undefined) || settings.defaultShiftId

export const effectiveShift = (employee: Pick<Employee, 'shiftId'>, crmRoleId: string | undefined, settings: Pick<HrSettings, 'shifts' | 'roleShiftDefaults' | 'defaultShiftId'>): Shift | undefined => {
  const id = effectiveShiftId(employee, crmRoleId, settings)
  return settings.shifts.find(shift => shift.id === id) ?? settings.shifts.find(shift => shift.id === settings.defaultShiftId)
}

export const effectiveProbationDays = (employee: Pick<Employee, 'probationDays'>, settings: Pick<HrSettings, 'probationDays'>): number => employee.probationDays ?? settings.probationDays

// Notice is shorter during probation.
export const effectiveNoticeDays = (employee: Pick<Employee, 'noticeDays' | 'status'>, settings: Pick<HrSettings, 'noticeDays' | 'probationNoticeDays'>): number =>
  employee.noticeDays ?? (employee.status === 'probation' ? settings.probationNoticeDays : settings.noticeDays)
