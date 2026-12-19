import { describe, expect, it } from 'vitest'
import { DEFAULT_APPROVALS, sanitizeApprovals } from '../../functions/src/crm/approvalsLib'
import { DEFAULT_INVENTORY_CONTROLS } from '../../functions/src/crm/unitControlsLib'
import { DEFAULT_VILLA_TYPES } from '../../functions/src/crm/villaTypesLib'
import { CRM_SETTINGS_SPEC, DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from './crmSettings'

describe('phase 3 settings keys', () => {
  it('an empty or damaged document gives the defaults', () => {
    for (const raw of [undefined, null, {}, 'x', { approvals: 5, inventoryControls: [], villaTypes: 'x' }]) {
      const settings = sanitizeCrmSettings(raw)
      expect(settings.approvals).toEqual(sanitizeApprovals(undefined))
      expect(settings.approvals).toEqual(DEFAULT_APPROVALS)
      expect(settings.inventoryControls).toEqual(DEFAULT_INVENTORY_CONTROLS)
      expect(settings.villaTypes).toEqual(DEFAULT_VILLA_TYPES)
    }
    expect(DEFAULT_CRM_SETTINGS).toMatchObject({ approvals: DEFAULT_APPROVALS, inventoryControls: DEFAULT_INVENTORY_CONTROLS, villaTypes: DEFAULT_VILLA_TYPES })
  })
  it('stored values are kept and survive a save round trip', () => {
    const saved = sanitizeCrmSettings({ inventoryControls: { blockHours: 12 }, villaTypes: [{ id: 'c-typea', label: 'Type A', active: true }] })
    expect(saved.inventoryControls.blockHours).toBe(12)
    expect(saved.inventoryControls.extendHours).toBe(DEFAULT_INVENTORY_CONTROLS.extendHours)
    const again = sanitizeCrmSettings(CRM_SETTINGS_SPEC.toRemote(saved))
    expect(again.inventoryControls).toEqual(saved.inventoryControls)
    expect(again.villaTypes).toEqual(saved.villaTypes)
    expect(again.approvals).toEqual(saved.approvals)
  })
})
