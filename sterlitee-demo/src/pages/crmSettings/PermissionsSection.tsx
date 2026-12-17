import { DEFAULT_PERMISSIONS, ROLES, sanitizePermissions, type RolePermissions } from '../../auth/roles'
import { SectionFrame, useDraft, type SectionProps } from './section'

type Key = keyof RolePermissions
const GROUPS: { key: Key; title: string; hint: string; builtInOnly?: boolean }[] = [
  { key: 'pricingRoles', title: 'Edit prices and rates', hint: 'Change a unit’s pricing inputs.' },
  { key: 'unitStatusRoles', title: 'Change unit status', hint: 'Put a unit on hold or make it available again.' },
  { key: 'bookingRoles', title: 'Book a villa', hint: 'Book a unit for a lead, which moves the lead and creates the deal.' },
  { key: 'releaseRoles', title: 'Release a booked or sold unit', hint: 'Releasing a unit would orphan its deal, so it is a separate permission.' },
  { key: 'ownOnlyRoles', title: 'See only their own records', hint: 'Limits leads, deals, visits and tasks to the person’s own. Applies to built-in roles; custom roles have their own switch in the Admin Console.', builtInOnly: true },
]
const BUILT_IN = new Set(ROLES.map(role => role.id))

export function PermissionsSection({ settings, save, notify, roles }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.permissions)
  const toggle = (key: Key, id: string, on: boolean) => setDraft({ ...draft, [key]: on ? [...draft[key], id] : draft[key].filter(item => item !== id) })
  const commit = () => {
    save(current => ({ ...current, permissions: sanitizePermissions(draft) }))
    notify('Saved')
  }
  return (
    <SectionFrame title="Permissions" hint="Who can do what with inventory and which roles are limited to their own records. Admin can always do everything." dirty={dirty} errors={[]} onSave={commit} onReset={() => setDraft(DEFAULT_PERMISSIONS)}>
      {GROUPS.map(group => (
        <div key={group.key}>
          <h3>{group.title}</h3>
          <p className="hr-muted">{group.hint}</p>
          <div className="hr-checks">
            {roles.filter(role => role.id !== 'admin' && (!group.builtInOnly || BUILT_IN.has(role.id))).map(role => (
              <label key={role.id} className="hr-check"><input type="checkbox" checked={draft[group.key].includes(role.id)} onChange={event => toggle(group.key, role.id, event.target.checked)} />{role.label}</label>
            ))}
          </div>
        </div>
      ))}
    </SectionFrame>
  )
}
