import type { ConfigItem, Lists } from '../../../functions/src/crm/listsLib'
import { ListEditor, listErrors } from './ListEditor'
import { useListsSection } from './ListSections'
import { SectionFrame, type SectionProps } from './section'

export const FINANCE_LISTS = [
  { name: 'departments', title: 'Departments', noun: 'Department' },
  { name: 'expenseHeads', title: 'Expense heads', noun: 'Expense head' },
  { name: 'vendorKinds', title: 'Vendor kinds', noun: 'Vendor kind' },
] as const satisfies readonly { name: keyof Lists; title: string; noun: string }[]

const plain = (id: string): ConfigItem => ({ id, label: '', active: true })

export function FinanceListsSection(props: SectionProps) {
  const { draft, setDraft, dirty, save, reset } = useListsSection(props, FINANCE_LISTS.map(item => item.name))
  const errors = FINANCE_LISTS.flatMap(item => listErrors(item.title, (draft[item.name] ?? []) as ConfigItem[]))
  return (
    <SectionFrame title="Finance lists" hint="The departments, expense heads and vendor kinds used by budgets, bills and payments. Built-in items can be renamed or hidden but not removed; hiding keeps old records readable."
      dirty={dirty} errors={errors} onSave={save} onReset={reset}>
      {FINANCE_LISTS.map(item => (
        <div key={item.name}>
          <h3>{item.title}</h3>
          <ListEditor items={(draft[item.name] ?? []) as ConfigItem[]} noun={item.noun} blank={plain} onChange={items => setDraft({ ...draft, [item.name]: items })} />
        </div>
      ))}
    </SectionFrame>
  )
}
