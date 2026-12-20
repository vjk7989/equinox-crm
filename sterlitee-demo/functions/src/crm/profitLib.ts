// Villa / project profitability. Pure; integer paise.
import { splitProRata } from './moneyLib'

export type RevenueBasis = 'agreement' | 'receipts'
export type AllocationBasis = 'bua' | 'equal' | 'saleValue' | 'none'

export interface VillaInput {
  unitId: string
  projectId: string
  entityId: string
  villaType: string
  buaSqft: number
  saleValuePaise: number
  agreementValuePaise: number
  receiptsPaise: number
  refundsPaise: number
  directBillsPaise: number
  commissionsPaise: number
}
export interface ProjectCost { projectId: string; sharedBillsPaise: number }
export interface VillaProfit {
  unitId: string; projectId: string; entityId: string; villaType: string
  revenuePaise: number; directPaise: number; commissionPaise: number; sharedPaise: number; profitPaise: number
}
export interface Rollup { key: string; revenuePaise: number; directPaise: number; commissionPaise: number; sharedPaise: number; unallocatedPaise: number; profitPaise: number }
export interface ProfitResult {
  villas: VillaProfit[]
  unallocated: { projectId: string; paise: number }[] // shared costs not pushed to villas
  byProject: Rollup[]
  byVillaType: Rollup[]
  byEntity: Rollup[]
}

const weightOf = (v: VillaInput, basis: AllocationBasis) => (basis === 'bua' ? v.buaSqft : basis === 'saleValue' ? v.saleValuePaise : 1)

export function profitability(i: { villas: VillaInput[]; projectCosts: ProjectCost[]; revenueBasis: RevenueBasis; allocation: AllocationBasis }): ProfitResult {
  const shared = new Map<string, number>()
  for (const c of i.projectCosts) shared.set(c.projectId, (shared.get(c.projectId) ?? 0) + c.sharedBillsPaise)
  const projectIds = new Set<string>([...shared.keys(), ...i.villas.map(v => v.projectId)])

  const sharedOf = new Map<string, number>() // per unitId
  const unallocated: { projectId: string; paise: number }[] = []
  for (const projectId of [...projectIds].sort()) {
    const total = shared.get(projectId) ?? 0
    const vs = i.villas.filter(v => v.projectId === projectId)
    let left = total
    if (i.allocation !== 'none' && vs.length && total > 0) {
      let weights = vs.map(v => { const w = weightOf(v, i.allocation); return Number.isFinite(w) && w > 0 ? w : 0 })
      if (weights.every(w => w <= 0)) weights = vs.map(() => 1) // no usable weights: equal
      const parts = splitProRata(total, weights)
      vs.forEach((v, k) => sharedOf.set(v.unitId, parts[k]))
      left = total - parts.reduce((a, b) => a + b, 0)
    }
    if (left !== 0) unallocated.push({ projectId, paise: left })
  }

  const villas = i.villas.map((v): VillaProfit => {
    const revenue = i.revenueBasis === 'agreement' ? v.agreementValuePaise : v.receiptsPaise - v.refundsPaise
    const sh = sharedOf.get(v.unitId) ?? 0
    return {
      unitId: v.unitId, projectId: v.projectId, entityId: v.entityId, villaType: v.villaType,
      revenuePaise: revenue, directPaise: v.directBillsPaise, commissionPaise: v.commissionsPaise, sharedPaise: sh,
      profitPaise: revenue - v.directBillsPaise - v.commissionsPaise - sh,
    }
  })

  const roll = (keyOf: (v: VillaProfit) => string, unallocKey?: (projectId: string) => string | null): Rollup[] => {
    const m = new Map<string, Rollup>()
    const get = (key: string) => {
      let r = m.get(key)
      if (!r) { r = { key, revenuePaise: 0, directPaise: 0, commissionPaise: 0, sharedPaise: 0, unallocatedPaise: 0, profitPaise: 0 }; m.set(key, r) }
      return r
    }
    for (const v of villas) {
      const r = get(keyOf(v))
      r.revenuePaise += v.revenuePaise; r.directPaise += v.directPaise; r.commissionPaise += v.commissionPaise; r.sharedPaise += v.sharedPaise; r.profitPaise += v.profitPaise
    }
    if (unallocKey) for (const u of unallocated) {
      const k = unallocKey(u.projectId)
      if (k === null) continue
      const r = get(k)
      r.unallocatedPaise += u.paise; r.profitPaise -= u.paise
    }
    return [...m.values()].sort((a, b) => (a.key < b.key ? -1 : 1))
  }
  // Unallocated cost belongs to a project; only the project rollup carries it, so type/entity rollups sum to allocated figures only.
  return { villas, unallocated, byProject: roll(v => v.projectId, p => p), byVillaType: roll(v => v.villaType), byEntity: roll(v => v.entityId) }
}
