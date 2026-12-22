export type NavItem = { id: string; title: string }
export type NavGroup<TItem extends NavItem = NavItem> = { heading: string; items: TItem[] }

// Display order; an id not listed lands in the last group so a new section is never hidden.
const GROUPS: { heading: string; ids: string[] }[] = [
  { heading: 'Leads and sales', ids: ['lead-options', 'quick-choices', 'deals', 'tags', 'custom-lists', 'scheduling', 'tasks', 'scoring', 'assignment', 'approvals', 'collections', 'command', 'reports'] },
  { heading: 'Bookings and finance', ids: ['entities', 'booking-settings', 'doc-templates', 'booking-lists', 'finance', 'finance-lists', 'commission', 'partners'] },
  { heading: 'Inventory and pricing', ids: ['inventory', 'villa-controls', 'villa-types', 'cost-sheet'] },
  { heading: 'Integrations', ids: ['google-ads', 'website', 'meta', 'meta-manage', 'marketing', 'telephony', 'whatsapp', 'whatsapp-bot', 'email'] },
  { heading: 'Access and forms', ids: ['permissions', 'security', 'forms', 'questionnaire', 'gre-desk', 'gre-register'] },
  { heading: 'System', ids: ['dashboard', 'system'] },
]

export function groupSections<TItem extends NavItem>(items: TItem[], query: string): NavGroup<TItem>[] {
  const squash = (text: string) => text.replace(/\s+/g, '').toLowerCase()
  const needle = squash(query)
  const shown = needle ? items.filter(item => squash(item.title).includes(needle)) : items
  const known = new Set(GROUPS.flatMap(group => group.ids))
  const groups = GROUPS.map(group => ({ heading: group.heading, items: group.ids.flatMap(id => shown.filter(item => item.id === id)) }))
  const last = groups[groups.length - 1]
  last.items.push(...shown.filter(item => !known.has(item.id)))
  return groups.filter(group => group.items.length > 0)
}
