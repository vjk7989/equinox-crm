import { createSpec, isRecord } from './spec'
import { sanitizeRates } from '../../functions/src/crm/ratesLib'
import type { Rates } from './pricing'

export { sanitizeRates }

export type RatesDoc = { rates: Rates | null }

const EMPTY: RatesDoc = { rates: null }

export const RATES_SPEC = createSpec<RatesDoc>({
  storageKey: 'sterlitee.rates',
  empty: EMPTY,
  fromRemote: raw => ({ rates: isRecord(raw) ? sanitizeRates(raw.rates) : null }),
  toRemote: doc => ({ version: 1, updatedAt: Date.now(), rates: doc.rates }),
})
