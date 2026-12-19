import type { CrmSection } from '../CrmSettings'
import { VillaTypesSection } from './VillaTypesSection'

// The settings page is admin-only, so this section is only reachable by admins.
export const villaTypeSections: CrmSection[] = [{ id: 'villa-types', title: 'Villa types', component: VillaTypesSection }]
