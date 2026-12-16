import { canView, type PageId, type Role } from './auth/roles'

const TAB_PRIORITY: PageId[] = ['leads', 'visits', 'tasks', 'deals', 'payments', 'inventory', 'dashboard']

// The role's home plus its first three viewable priority pages; the tab bar adds "More" itself.
export const tabsFor = (role: Role): PageId[] => [role.home, ...TAB_PRIORITY.filter(id => id !== role.home && canView(role, id)).slice(0, 3)]
