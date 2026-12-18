import type { Documents } from '../auth/documents'
import { createActivity } from '../auth/leadActivities'
import { permissionChecks, type Role } from '../auth/roles'
import type { DocumentId } from '../config'
import { BOOKED_UNIT_STATUS, idsWhere } from '../../functions/src/crm/listsLib'
import type { Unit } from '../data'
import { bookUnitTransaction } from '../data/crmCollections'
import { RECORD_STORES } from '../data/records'
import { BOOKED_STATUS_ID } from './leadStatuses'
import { inr } from '../data/util'
import { priceVilla, type CostSheet, type PricingInput, type Rates } from './pricing'
import { DEFAULT_CRM_SETTINGS, type CrmSettings } from './crmSettings'
import { sanitizeRates } from './rates'

type Row = Record<string, any>
export type PricingPatch = Partial<Pick<Unit, 'plotArea' | 'facing' | 'buaOverride' | 'dimension' | 'plc'>>

type BuildArgs = {
  documents: Documents
  updateDocument: <K extends DocumentId>(id: K, mutation: (doc: Documents[K]) => Documents[K]) => void
  store: Record<string, Row[]>
  role: Role
  user: { email: string; name: string }
  notify: (message: string) => void
  crm?: CrmSettings // admin-editable status flags and role permissions; missing means the built-in rules
}

const UNITS = RECORD_STORES.inventory
const pricingInput = (unit: Unit): PricingInput => ({ plotArea: unit.plotArea, facing: unit.facing, dimension: unit.dimension, buaOverride: unit.buaOverride, plc: unit.plc, plot1: unit.plot1 })

export const whatsappShareUrl = (text: string) => `https://wa.me/?text=${encodeURIComponent(text)}`

export function costSheetSummary(unit: Unit, sheet: CostSheet): string {
  return [
    `${unit.project} - Villa ${unit.unitNo}`,
    `Villa area: ${unit.plotArea} sq ft | Facing: ${unit.facing} | Built-up: ${sheet.bua} sq ft`,
    `Total villa cost: ${inr(sheet.totalVillaCost)} (${inr(sheet.perSqft)} per sq ft)`,
    `GST and legal: ${inr(sheet.gstLegalTotal)}`,
    `Grand total: ${inr(sheet.grandTotal)}`,
  ].join('\n')
}

export function buildInventoryValue({ documents, updateDocument, store, role, user, notify, crm = DEFAULT_CRM_SETTINGS }: BuildArgs) {
  const { lists } = crm
  const checks = permissionChecks(crm.permissions)
  const BOOKABLE = idsWhere(lists.unitStatuses, item => item.bookable)
  const LOCKED = idsWhere(lists.unitStatuses, item => item.locked)
  const AVAILABLE = idsWhere(lists.unitStatuses, item => item.available)[0] ?? 'Available'
  const units = UNITS.merge(documents.inventory) as unknown as Unit[]
  const rates = documents.rates.rates
  const canChangeStatus = checks.canChangeUnitStatus(role)
  const canPrice = checks.canEditPricing(role)
  const canBook = checks.canBookUnit(role)
  const canRelease = checks.canReleaseUnit(role)
  const releaseDenied = crm.permissions.releaseRoles.length ? 'You do not have permission to release a booked or sold villa' : 'Only an admin can release a booked or sold villa'
  const unitOf = (id: string) => units.find(unit => unit.id === id)

  return {
    units,
    ratesDoc: documents.rates,
    rates,
    canChangeStatus,
    canEditPricing: canPrice,
    canBook,
    // Villas a lead can be converted into a deal on, with the rate-card total villa cost.
    bookableUnits: rates ? units.filter(unit => BOOKABLE.includes(unit.status) && !unit.plot1).flatMap(unit => { const sheet = priceVilla(pricingInput(unit), rates); return sheet ? [{ id: unit.id, unitNo: unit.unitNo, project: unit.project, price: sheet.totalVillaCost }] : [] }) : [],

    // Booking has its own flow (deal, lead status), so it is not a plain status change.
    setStatus: (unitId: string, status: string) => {
      if (!canChangeStatus || !lists.unitStatuses.some(item => item.id === status) || status === BOOKED_UNIT_STATUS) return
      // Locked statuses (Booked, Sold) are reached only through booking a villa for a lead, never by hand.
      if (LOCKED.includes(status) && unitOf(unitId)?.status !== status) return notify('Booked and sold villas come from booking a villa for a lead')
      // Leaving Booked or Sold would orphan the deal and leave the lead marked Sold, so only an admin may.
      const releasing = (unit?: Unit) => Boolean(unit) && LOCKED.includes(unit!.status) && unit!.status !== status && !canRelease
      if (releasing(unitOf(unitId))) return notify(releaseDenied)
      // The view may be stale, so the stored unit is re-read inside the mutation; a lost race only reports.
      let blocked = false
      updateDocument('inventory', doc => {
        blocked = releasing((UNITS.merge(doc) as unknown as Unit[]).find(unit => unit.id === unitId))
        return blocked ? doc : UNITS.patch(doc, unitId, { status })
      })
      if (blocked) notify(releaseDenied)
    },

    patchPricing: (unitId: string, patch: PricingPatch) => {
      if (!canPrice) return
      updateDocument('inventory', doc => UNITS.patch(doc, unitId, patch))
    },

    clubPlots: (unitId: string, otherId: string) => {
      const first = unitOf(unitId), second = unitOf(otherId)
      const single = (unit?: Unit): unit is Unit => Boolean(unit) && BOOKABLE.includes(unit!.status) && !unit!.plot1
      if (!canPrice || unitId === otherId || !single(first) || !single(second)) return
      const [a, b] = [first, second].sort((x, y) => x.unitNo.localeCompare(y.unitNo, undefined, { numeric: true }))
      const merged = { id: `U-RP-${a.unitNo}-${b.unitNo}`, project: a.project, tower: '', floor: 0, unitNo: `${a.unitNo} & ${b.unitNo}`, config: 'Villa', carpet: 0, sba: 0, facing: a.facing, price: 0, rate: 0, status: first.status === 'Hold' || second.status === 'Hold' ? 'Hold' : 'Available', rera: '', plotArea: a.plotArea + b.plotArea, buaOverride: 0, plot1: a.unitNo, plot2: b.unitNo }
      updateDocument('inventory', doc => {
        const current = UNITS.merge(doc) as unknown as Unit[]
        if (!single(current.find(unit => unit.id === a.id)) || !single(current.find(unit => unit.id === b.id))) return doc
        return UNITS.remove(UNITS.remove(UNITS.add(doc, merged), a.id), b.id)
      })
      notify(`Clubbed villas ${merged.unitNo}`)
    },

    // Unit, deal and lead change in one transaction; a rejection reaches the caller so the form can show it.
    bookUnit: async (unitId: string, leadId: string): Promise<void> => {
      const unit = unitOf(unitId)
      const lead = store.leads.find(item => item.id === leadId)
      const sheet = unit && rates ? priceVilla(pricingInput(unit), rates) : null
      if (!canBook || !unit || !lead || !sheet || !BOOKABLE.includes(unit.status)) return
      const dealId = `D-${unit.id}-${leadId}`
      const body = `Booked villa ${unit.unitNo} (${unit.project}) at ${inr(sheet.totalVillaCost)} total villa cost.`
      const deal = { id: dealId, unit: `Villa ${unit.unitNo}`, unitId: unit.id, customer: lead.name, phone: lead.phone, email: lead.email, value: sheet.totalVillaCost, exec: lead.exec, stage: lists.bookingStage, project: unit.project, created: new Date().toISOString() }
      const outcome = await bookUnitTransaction({ unitId: unit.id, bookable: BOOKABLE, unitPatch: { status: BOOKED_UNIT_STATUS, leadId, dealId }, dealId, deal, leadId, leadPatch: { status: BOOKED_STATUS_ID } })
      if (outcome === 'lost') return notify('This villa was just booked by someone else')
      void createActivity({ leadId, kind: 'system', body, authorEmail: user.email, authorName: user.name }).then(result => { if (!result.ok) notify("Couldn't add the booking note to the timeline") })
      notify(`Villa ${unit.unitNo} booked`)
    },

    saveRates: (next: Rates): boolean => {
      const clean = canPrice ? sanitizeRates(next) : null
      if (!clean) {
        notify(canPrice ? 'Rates are invalid: check every figure' : 'Only an admin can change rates')
        return false
      }
      updateDocument('rates', () => ({ rates: clean }))
      return true
    },
  }
}

export type InventoryValue = ReturnType<typeof buildInventoryValue>
