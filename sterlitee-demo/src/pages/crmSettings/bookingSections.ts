import type { CrmSection } from '../CrmSettings'
import { BookingListsSection } from './BookingListsSection'
import { BookingSettingsSection } from './BookingSettingsSection'
import { DocTemplatesSection } from './DocTemplatesSection'
import { EntitiesSection } from './EntitiesSection'

// Admin-only page, so every section here is reachable by admins only.
export const bookingSections: CrmSection[] = [
  { id: 'entities', title: 'Companies and projects', component: EntitiesSection },
  { id: 'booking-settings', title: 'Booking settings', component: BookingSettingsSection },
  { id: 'doc-templates', title: 'Letter templates', component: DocTemplatesSection },
  { id: 'booking-lists', title: 'Booking lists', component: BookingListsSection },
]
