import { setGlobalOptions } from 'firebase-functions/v2'

export const SERVICE_ACCOUNT = 'crm-functions@regal-park-crm.iam.gserviceaccount.com'
// invoker 'private' avoids deploy binding allUsers (org policy); cloudbuild opens each service with --no-invoker-iam-check.
// Every function runs as the dedicated account. Each module that defines functions imports this first, because the
// options only apply to functions declared after they are set and CommonJS evaluates imports in order.
setGlobalOptions({ region: 'asia-south1', serviceAccount: SERVICE_ACCOUNT, invoker: 'private' })
