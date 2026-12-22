import { Badge } from '../ui/Badge'
import { GRE_DESK_SOURCE } from './leadViews'

export const isGreLead = (row: Record<string, any>) => row.firstSource === GRE_DESK_SOURCE

// Shown on lead rows, cards and record headers so front-desk walk-ins stand out.
export const GreBadge = ({ row }: { row: Record<string, any> }) => (isGreLead(row) ? <Badge color="turquoise">GRE desk</Badge> : null)
