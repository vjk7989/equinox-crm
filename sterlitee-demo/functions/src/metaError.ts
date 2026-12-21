import { HttpsError } from 'firebase-functions/v2/https'
import { GraphError } from './graphClient'

export const APP_BLOCKED_MESSAGE = "Meta has blocked API access for the CRM's Meta app. In Meta for Developers, open the app's dashboard and clear the alert (often app review, data use checkup, or business verification), then try again."
export const TOKEN_EXPIRED_MESSAGE = 'The Meta access token has expired or was revoked. Reconnect Meta in Settings.'
export const AD_ACCOUNT_MESSAGE = 'Meta did not allow this. Check the ad account is assigned to the CRM system user'

// Graph messages are already token-scrubbed by graphClient. `detail` overrides the generic 'unavailable' text; adAccountHint=false keeps #200/#10 generic for non-ad callers.
export function metaHttpsError(error: unknown, detail?: string, adAccountHint = true): never {
  if (!(error instanceof GraphError)) throw error
  if (error.subcode === 5258005 || /API access blocked/i.test(error.message)) throw new HttpsError('failed-precondition', APP_BLOCKED_MESSAGE)
  if (error.code === 190) throw new HttpsError('failed-precondition', TOKEN_EXPIRED_MESSAGE)
  if (adAccountHint && (error.code === 200 || error.code === 10)) throw new HttpsError('permission-denied', AD_ACCOUNT_MESSAGE)
  throw new HttpsError('unavailable', `Meta: ${detail ?? error.message}`)
}
