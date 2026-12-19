import type { UnitPricingSource } from '../../functions/src/crm/unitPricingInput'

// One mapping for the client and the booking trigger, so a booked deal is priced like the cost sheet.
export { unitPricingInput, unitPricingSourceOf, type UnitPricingSource } from '../../functions/src/crm/unitPricingInput'

// Fields the pricing editor may write on a unit; pricingReason is stored with the change for the price history.
export type PricingPatch = Partial<UnitPricingSource & { villaTypeId: string; pricingReason: string }>
