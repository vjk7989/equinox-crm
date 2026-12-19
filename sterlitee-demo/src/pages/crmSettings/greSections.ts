import type { CrmSection } from '../CrmSettings'
import { GreDeskSection } from './GreDeskSection'
import { GreRegisterSection } from './GreRegisterSection'

export const greSections: CrmSection[] = [
  { id: 'gre-desk', title: 'GRE desk', component: GreDeskSection },
  { id: 'gre-register', title: 'GRE check-ins', component: GreRegisterSection },
]
