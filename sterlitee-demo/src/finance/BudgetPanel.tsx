import { useState } from 'react'
import { inrExact } from '../data/util'
import { istDate } from '../../functions/src/crm/moneyLib'
import type { BudgetPeriod } from '../../functions/src/crm/financeSettingsLib'
import { Badge } from '../ui/Badge'
import { Button } from '../ui/Button'
import { DataList } from '../ui/DataList'
import { FilterBar } from '../ui/FilterBar'
import { Select } from '../ui/Select'
import { BudgetDialog } from './BudgetDialog'
import { budgetGrid, budgetTone, currentPeriodKey, periodOptions, type Row } from './financeClient'

const rupees = (paise: number) => inrExact(paise / 100)
type Item = { id: string; label: string }

type Props = {
  period: BudgetPeriod
  warnBp: number
  projects: Item[]
  departments: Item[]
  heads: Item[]
  budgets: Row[]
  bills: Row[]
  loading: boolean
  failed: boolean
  retry: () => void
  canSet: boolean
  notify: (message: string) => void
}

/** Budget against spend by department and expense head, for one project and period. */
export function BudgetPanel({ period, warnBp, projects, departments, heads, budgets, bills, loading, failed, retry, canSet, notify }: Props) {
  const today = istDate()
  const options = periodOptions(period, today)
  const [key, setKey] = useState(currentPeriodKey(period, today))
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '')
  const [editing, setEditing] = useState<{ departmentId: string; headId: string } | null>(null)
  const project = projects.some(item => item.id === projectId) ? projectId : projects[0]?.id ?? ''
  const grid = budgetGrid(budgets, bills, { projectId: project, period, key })
  const budgetOf = (departmentId: string, headId: string) => budgets.find(row => row.projectId === project && row.periodKey === key && row.departmentId === departmentId && row.headId === headId)
  const labelOf = (list: Item[], id: string) => list.find(item => item.id === id)?.label ?? id
  const totals = [...grid.values()].reduce((sum, cell) => ({ budget: sum.budget + cell.budgetPaise, actual: sum.actual + cell.actualPaise }), { budget: 0, actual: 0 })
  // Departments and heads that no longer offer a choice still show when they hold a budget or spend.
  const usedDepartments = new Set([...grid.keys()].map(cell => cell.split('|')[0]))
  const usedHeads = new Set([...grid.keys()].map(cell => cell.split('|')[1]))
  const rowsOf = departments.map(item => item.id).concat([...usedDepartments].filter(id => !departments.some(item => item.id === id)))
  const columnsOf = heads.map(item => item.id).concat([...usedHeads].filter(id => !heads.some(item => item.id === id)))
  const done = (message: string) => { setEditing(null); notify(message) }

  return (
    <>
      <FilterBar label="Budget filters">
        <Select label="Period" compact value={key} onChange={setKey} options={options.map(option => ({ value: option.key, label: option.label }))} />
        <Select label="Project" compact value={project} onChange={setProjectId} options={projects.map(item => ({ value: item.id, label: item.label }))} />
      </FilterBar>
      <p>Budget <strong className="num">{rupees(totals.budget)}</strong>, spent <strong className="num">{rupees(totals.actual)}</strong> (amounts before GST). Select a cell to set or revise it.</p>
      <DataList
        label="Budget by department and expense head" rows={rowsOf} rowKey={id => id} loading={loading} error={failed ? { message: 'Could not load budgets.', onRetry: retry } : undefined}
        empty={{ message: 'No departments are set up yet.' }}
        columns={[
          { key: 'department', header: 'Department', render: id => labelOf(departments, id) },
          ...columnsOf.map(headId => ({
            key: headId, header: labelOf(heads, headId),
            render: (departmentId: string) => {
              const cell = grid.get(`${departmentId}|${headId}`)
              const body = !cell
                ? <span className="hr-muted">{canSet ? 'Set budget' : 'No budget'}</span>
                : (
                  <>
                    <span className="num">{rupees(cell.actualPaise)} of {cell.unbudgeted ? 'no budget' : rupees(cell.budgetPaise)}</span>{' '}
                    <Badge tone={budgetTone(cell, warnBp)}>{cell.unbudgeted ? 'No budget' : `${cell.usedBp / 100}% used`}</Badge>
                  </>
                )
              return canSet ? <Button variant="link" size="sm" onClick={() => setEditing({ departmentId, headId })}>{body}</Button> : body
            },
          })),
        ]}
      />
      {editing && (
        <BudgetDialog
          title={`${labelOf(departments, editing.departmentId)} · ${labelOf(heads, editing.headId)}`} projectId={project} departmentId={editing.departmentId} headId={editing.headId} periodKey={key}
          budget={budgetOf(editing.departmentId, editing.headId)} onClose={() => setEditing(null)} onDone={done}
        />
      )}
    </>
  )
}
