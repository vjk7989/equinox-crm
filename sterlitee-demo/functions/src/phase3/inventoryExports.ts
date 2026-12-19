import { getFirestore } from 'firebase-admin/firestore'
import { applyApprovedUnit, type UnitApprovalPayload, type UnitApprovalType } from '../unitControls'

export { unitControl, expireUnitBlocks, unitHistory } from '../unitControls'

// Called by the CRM approvals engine on the final approval of a villa request.
export const applyUnitApproval = (type: UnitApprovalType, unitId: string, payload: UnitApprovalPayload) => applyApprovedUnit(getFirestore(), type, unitId, payload)
export type { UnitApprovalPayload, UnitApprovalType } from '../unitControls'
