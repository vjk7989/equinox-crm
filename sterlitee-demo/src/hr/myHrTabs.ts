export const MY_HR_TABS = [
  { id: 'attendance', label: 'Attendance' },
  { id: 'leave', label: 'Leave' },
  { id: 'payslips', label: 'Payslips' },
  { id: 'claims', label: 'Claims' },
  { id: 'letters', label: 'Letters' },
  { id: 'assets', label: 'Assets' },
  { id: 'kpis', label: 'My KPIs' },
  { id: 'appraisal', label: 'Appraisal' },
  { id: 'resign', label: 'Resign' },
  { id: 'approvals', label: 'Approvals' },
] as const
export type MyHrTab = (typeof MY_HR_TABS)[number]['id']
export const isMyHrTab = (value: string): value is MyHrTab => MY_HR_TABS.some(tab => tab.id === value)
