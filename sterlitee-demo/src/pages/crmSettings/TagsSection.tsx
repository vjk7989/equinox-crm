import type { ConfigItem, Lists } from '../../../functions/src/crm/listsLib'
import { ListEditor, listErrors } from './ListEditor'
import { useListsSection } from './ListSections'
import { SectionFrame, type SectionProps } from './section'

export const TAG_SECTION_LISTS: { name: 'leadTags' | 'unitTags' | 'dealTags' | 'customerTags'; title: string }[] = [
  { name: 'leadTags', title: 'Lead tags' },
  { name: 'unitTags', title: 'Villa tags' },
  { name: 'dealTags', title: 'Deal tags' },
  { name: 'customerTags', title: 'Customer tags' },
]

const blank = (id: string): ConfigItem => ({ id, label: '', active: true })

// The four tag lists: the admin renames, colours, reorders and hides tags; nothing is built in.
export function TagsSection(props: SectionProps) {
  const { draft, setDraft, dirty, save, reset } = useListsSection(props, TAG_SECTION_LISTS.map(item => item.name))
  const errors = TAG_SECTION_LISTS.flatMap(item => listErrors(item.title, (draft[item.name] ?? []) as ConfigItem[], { optional: true }))
  return (
    <SectionFrame title="Tags" hint="Tags people put on leads, villas, deals and customers. Colours show on the tag chips." dirty={dirty} errors={errors} onSave={save} onReset={reset}>
      {TAG_SECTION_LISTS.map(item => (
        <div key={item.name}>
          <h3>{item.title}</h3>
          <ListEditor items={(draft[item.name] ?? []) as ConfigItem[]} noun="Tag" withColor blank={blank} onChange={items => setDraft({ ...draft, [item.name]: items } as Partial<Lists>)} />
        </div>
      ))}
    </SectionFrame>
  )
}
