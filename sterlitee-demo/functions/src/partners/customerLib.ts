// What registration and attribution share: the customer's phone lock, entry dates and matching a lead's partner to the registry.
import { istToday } from '../crm/receiptLib'
import { nameKey } from './verifiedLib'

type Row = Record<string, unknown>

export const phoneLockPath = (phoneKey: string) => `partner_keys/phone-${phoneKey}`

export const protectionEnd = (from: Date, days: number): string => (days ? new Date(from.getTime() + days * 86_400_000).toISOString() : '')

export { enteredAt } from '../crm/leadTriggersLib'

export const dayOf = (instant: string): string => (Number.isNaN(Date.parse(instant)) ? '' : istToday(Date.parse(instant)))

// lead.partner holds the list id, or for older leads the partner's name.
export const isPartner = (value: string, id: string, partner: Row): boolean => {
  const wanted = nameKey(value)
  return wanted !== '' && [id, partner.listItemId, partner.name].some(item => nameKey(item) === wanted)
}

// The value a lead's `partner` field takes for this partner; commissions match on it.
export const leadValueOf = (id: string, partner: Row): string => String(partner.listItemId || id)

export const isLiveLead = (lead: Row): boolean => lead.archived !== true && !lead.mergedInto
