import { DEFAULT_PERMISSIONS, PAGE_LABELS, ROLES, pageRolesOf, sanitizePermissions, type PageId, type RolePermissions } from '../../auth/roles'
import { SectionFrame, useDraft, type SectionProps } from './section'

type Key = Exclude<keyof RolePermissions, 'landing'>
const GROUPS: { key: Key; title: string; hint: string; builtInOnly?: boolean }[] = [
  { key: 'pricingRoles', title: 'Edit prices and rates', hint: 'Change a unit’s pricing inputs.' },
  { key: 'unitStatusRoles', title: 'Change unit status', hint: 'Put a unit on hold or make it available again.' },
  { key: 'bookingRoles', title: 'Book a villa', hint: 'Book a unit for a lead, which moves the lead and creates the deal.' },
  { key: 'releaseRoles', title: 'Release a booked or sold unit', hint: 'Releasing a unit would orphan its deal, so it is a separate permission.' },
  { key: 'crmReadRoles', title: 'Read CRM records', hint: 'Roles that can read leads, deals, visits, tasks, payments and inventory at all. Admin always can; HR is separate.' },
  { key: 'marketingRoles', title: 'Meta, WhatsApp and marketing management', hint: 'Roles that can manage Meta ads and leads, send bulk WhatsApp messages and open the Marketing page (budgets and spend). Admin always can.' },
  { key: 'ownOnlyRoles', title: 'See only their own records', hint: 'Limits leads, deals, visits and tasks to the person’s own. Applies to built-in roles; custom roles have their own switch in the Admin Console.', builtInOnly: true },
]
const BUILT_IN = new Set(ROLES.map(role => role.id))

export function PermissionsSection({ settings, save, notify, roles }: SectionProps) {
  const { draft, setDraft, dirty } = useDraft(settings.permissions)
  const toggle = (key: Key, id: string, on: boolean) => setDraft({ ...draft, [key]: on ? [...draft[key], id] : draft[key].filter(item => item !== id) })
  const commit = () => {
    save(current => ({ ...current, permissions: sanitizePermissions({ ...draft, ...pageRolesOf(current.permissions) }) }))
    notify('Saved')
  }
  return (
    <SectionFrame title="Permissions" hint="Who can do what with inventory and which roles are limited to their own records. Admin can always do everything." dirty={dirty} errors={[]} onSave={commit} onReset={() => setDraft(DEFAULT_PERMISSIONS)}>
      {GROUPS.map(group => (
        <div key={group.key}>
          <h3>{group.title}</h3>
          <p className="hr-muted">{group.hint}</p>
          <div className="hr-checks">
            {roles.filter(role => role.id !== 'admin' && role.id !== 'gre-desk' && (!group.builtInOnly || BUILT_IN.has(role.id))).map(role => (
              <label key={role.id} className="hr-check"><input type="checkbox" checked={draft[group.key].includes(role.id)} onChange={event => toggle(group.key, role.id, event.target.checked)} />{role.label}</label>
            ))}
          </div>
        </div>
      ))}
      <div>
        <h3>Landing page</h3>
        <p className="hr-muted">The page each built-in role sees after signing in. Only pages the role can already view are offered; it never grants access.</p>
        {ROLES.filter(role => role.id !== 'gre-desk').map(role => (
          <label key={role.id} className="in"><span>{role.label}</span>
            <select value={draft.landing[role.id] ?? role.home} onChange={event => setDraft({ ...draft, landing: { ...draft.landing, [role.id]: event.target.value as PageId } })}>
              {role.view.filter(page => page !== 'gre-desk').map(page => <option key={page} value={page}>{PAGE_LABELS[page]}</option>)}
            </select>
          </label>
        ))}
      </div>
    </SectionFrame>
  )
}
