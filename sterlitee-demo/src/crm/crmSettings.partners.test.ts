import { describe, expect, it } from 'vitest'
import { CRM_SETTINGS_SPEC, sanitizeCrmSettings } from './crmSettings'

// The settings page writes back exactly what this returns, replacing the document.
describe('partner settings survive a save from the settings page', () => {
  const chain = [{ upTo: null, steps: [{ kind: 'role', role: 'accounts' }] }]
  const roundTrip = (raw: object) => CRM_SETTINGS_SPEC.toRemote(sanitizeCrmSettings(raw)) as unknown as Record<string, any>
  it('keeps the partners key', () => {
    expect(roundTrip({ partners: { approvalRequired: false, alertDays: [90], kycDocs: [] } }).partners).toMatchObject({ approvalRequired: false, alertDays: [90] })
  })
  it('keeps the admin chain for partner approvals', () => {
    expect(roundTrip({ approvals: { chains: { partner: chain } } }).approvals.chains.partner).toEqual(chain)
  })
})
