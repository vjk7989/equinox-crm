import { Plus, Trash2 } from 'lucide-react'
import { IconButton } from '../../ui/Button'
import { DEFAULT_TASK_SETTINGS, type EscalationStep, type TaskSettings } from '../../../functions/src/tasks/taskSettingsLib'
import { freshDefaultLists, type ConfigItem } from '../../../functions/src/crm/listsLib'
import { ListEditor, listErrors } from './ListEditor'
import { Panel } from '../../ui/Panel'
import { SectionFrame, useDraft, type SectionProps } from './section'
import '../../styles/hr.css'
import '../../styles/crm-settings.css'
import '../../styles/tasks.css'

const TASK_LISTS = [
  { name: 'taskKinds', title: 'Task types', noun: 'Type' },
  { name: 'taskStatuses', title: 'Task statuses', noun: 'Status' },
  { name: 'taskPriorities', title: 'Priorities (the last is the most urgent)', noun: 'Priority' },
] as const
type TaskLists = Record<(typeof TASK_LISTS)[number]['name'], ConfigItem[]>
const MAX_STEPS = 5

export function TasksSection({ settings, save, notify, roles }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft<{ tasks: TaskSettings; lists: TaskLists }>({ tasks: settings.tasks, lists: { taskKinds: settings.lists.taskKinds, taskStatuses: settings.lists.taskStatuses, taskPriorities: settings.lists.taskPriorities } })
  const { tasks, lists } = draft
  const set = (patch: Partial<TaskSettings>) => setDraft({ ...draft, tasks: { ...tasks, ...patch } })
  const setStep = (index: number, patch: Partial<EscalationStep>) => set({ escalationSteps: tasks.escalationSteps.map((step, at) => (at === index ? { ...step, ...patch } : step)) })
  const errors = [
    ...TASK_LISTS.flatMap(item => listErrors(item.title, lists[item.name])),
    ...(tasks.escalationSteps.some(step => !(Number.isInteger(step.afterHours) && step.afterHours >= 1 && step.afterHours <= 2160)) ? ['Escalation: hours must be 1 to 2160'] : []),
    ...(!(Number.isInteger(tasks.reportDaysBack) && tasks.reportDaysBack >= 0 && tasks.reportDaysBack <= 31) ? ['Report days back must be 0 to 31'] : []),
  ]
  const onSave = () => {
    save(current => ({ ...current, tasks: { ...current.tasks, ...tasks }, lists: { ...current.lists, ...lists } }))
    notify('Task settings saved')
  }
  const onReset = () => {
    const defaults = freshDefaultLists()
    setDraft({ tasks: DEFAULT_TASK_SETTINGS, lists: { taskKinds: defaults.taskKinds, taskStatuses: defaults.taskStatuses, taskPriorities: defaults.taskPriorities } })
  }
  return (
    <SectionFrame title="Task settings" hint="Built-in items can be renamed or hidden, not removed." dirty={dirty} errors={errors} onSave={onSave} onReset={onReset}>
      <div className="tsk-form tsk-gap">
      {TASK_LISTS.map(item => <Panel key={item.name} title={item.title}>
        <ListEditor items={lists[item.name]} noun={item.noun} blank={id => ({ id, label: '', active: true })} onChange={next => setDraft({ ...draft, lists: { ...lists, [item.name]: next } })} />
      </Panel>)}
      <Panel title="Roles that manage tasks (admin always can)"><div className="hr-checks">
        {roles.filter(role => role.id !== 'admin').map(role => <label className="hr-check" key={role.id}><input type="checkbox" checked={tasks.manageRoles.includes(role.id)} onChange={event => set({ manageRoles: event.target.checked ? [...tasks.manageRoles, role.id] : tasks.manageRoles.filter(id => id !== role.id) })} />{role.label}</label>)}
      </div></Panel>
      <Panel title="Escalation of late tasks">
        <div className="cset-list">
          {tasks.escalationSteps.map((step, index) => <div className="cset-row" key={index}>
            <label>Hours late <input type="number" inputMode="numeric" min={1} max={2160} value={step.afterHours || ''} onChange={event => setStep(index, { afterHours: Number(event.target.value) })} /></label>
            <select aria-label="Tell" value={step.role ? 'role:' + step.role : 'level:' + step.level} onChange={event => { const [kind, value] = event.target.value.split(':'); setStep(index, kind === 'role' ? { role: value, level: 0 } : { role: '', level: Number(value) }) }}>
              {[1, 2, 3].map(level => <option key={level} value={'level:' + level}>Manager, {level} {level === 1 ? 'step' : 'steps'} up</option>)}
              {roles.map(role => <option key={role.id} value={'role:' + role.id}>Everyone with role {role.label}</option>)}
            </select>
            <IconButton label="Remove step" icon={<Trash2 size={14} />} onClick={() => set({ escalationSteps: tasks.escalationSteps.filter((_, at) => at !== index) })} />
          </div>)}
          <div className="hr-actions"><button type="button" className="btn" disabled={tasks.escalationSteps.length >= MAX_STEPS} onClick={() => set({ escalationSteps: [...tasks.escalationSteps, { afterHours: 24, level: 1, role: '' }] })}><Plus size={14} />Add step</button></div>
        </div>
      </Panel>
      <label className="in"><span>Days back a daily report can be filed</span><input type="number" inputMode="numeric" min={0} max={31} value={tasks.reportDaysBack} onChange={event => set({ reportDaysBack: Number(event.target.value) })} /></label>
      </div>
    </SectionFrame>
  )
}
