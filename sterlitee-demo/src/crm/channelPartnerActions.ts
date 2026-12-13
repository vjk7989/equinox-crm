import * as D from '../data'
import { RECORD_STORES } from '../data/records'
import { canCreate, scopeRows, type Role } from '../auth/roles'
import type { DocumentId } from '../config'
import type { Documents } from '../auth/documents'
import type { Mutation } from '../auth/useSharedDocuments'
import type { ChannelPartnersValue } from './channelPartnerContext'
import { leadContext } from './templates'
import { fireWhatsAppTrigger } from './whatsappTriggers'
import { applyOverride, applyReview, buildLeadFromRegistration, buildPartnerRecord, buildEmpanelment, canRegister, decideRegistration, EMPANELMENTS_STORE, findPartnerFor, leastLoadedExecutive, REGISTRATIONS_STORE, type Empanelment } from './channelPartners'

type Row = Record<string, any>

type BuildArgs = {
  documents: Documents
  updateDocument: <K extends DocumentId>(id: K, mutation: Mutation<K>) => void
  store: Record<string, Row[]>
  role: Role
  user: { email: string; name: string }
  addPartner: (row: Row) => void
  notify: (message: string) => void
}

const newRecordId = (prefix: string) => prefix + (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function' ? crypto.randomUUID().replace(/-/g, '').slice(0, 12) : Date.now().toString(36) + Math.random().toString(36).slice(2, 8))
const EXECUTIVES = D.EXECS.map(executive => executive.name)

// Ids and timestamps are created here, outside the mutations, because mutations can be replayed on conflict.
export function buildChannelPartnersValue({ documents, updateDocument, store, role, user, addPartner, notify }: BuildArgs): ChannelPartnersValue {
  const allApplications = EMPANELMENTS_STORE.merge(documents.cp_empanelments)
  const allRegistrations = REGISTRATIONS_STORE.merge(documents.cp_registrations)
  const isPartnerRole = role.id === 'partner'
  const canReview = canCreate(role, 'cp-empanelment')
  const canRegisterClients = canCreate(role, 'lead-registrations')
  const announce = (lead: Row) => { void fireWhatsAppTrigger('cp_registration', { templates: documents.templates.templates, recordId: String(lead.id), context: leadContext(lead, []), author: user, notify }) }
  const cityOf = (partnerId: string) => String(store.partners.find(partner => partner.id === partnerId)?.city ?? '')

  return {
    applications: scopeRows(role, 'cp-empanelment', allApplications) as Empanelment[],
    registrations: scopeRows(role, 'lead-registrations', allRegistrations) as ChannelPartnersValue['registrations'],
    partners: store.partners,
    leads: store.leads,
    ownFirm: isPartnerRole ? D.DEMO_PARTNER.firm : null,

    submitApplication: form => {
      if (!canReview) return
      const application = buildEmpanelment(form, { id: newRecordId('EMP-'), appliedBy: user.name, appliedAt: Date.now() })
      updateDocument('cp_empanelments', doc => EMPANELMENTS_STORE.upsert(doc, application))
      notify('Application submitted')
    },

    reviewApplication: (application, to, note) => {
      if (!canReview) return false
      const existing = to === 'Empanelled' && !application.partnerId ? findPartnerFor(application, store.partners) : undefined
      const partnerId = application.partnerId || existing?.id || newRecordId('CP-')
      const change = { to, note, reviewer: user.name, at: Date.now(), partnerId }
      if (!applyReview(application, change)) return false
      updateDocument('cp_empanelments', doc => EMPANELMENTS_STORE.update(doc, application.id, current => applyReview(current, change)))
      if (to === 'Empanelled' && !application.partnerId && !existing) addPartner(buildPartnerRecord(application, partnerId))
      return true
    },

    registerClient: (form, partner) => {
      const application = allApplications.find(item => item.partnerId === partner.id)
      if (!canRegisterClients || !canRegister(application) || (isPartnerRole && partner.id !== D.DEMO_PARTNER.id)) return null
      const at = Date.now()
      const { registration, lead } = decideRegistration(form, { id: newRecordId('REG-'), leadId: newRecordId('L-'), at, actor: user.name, onBehalf: !isPartnerRole, partner, executive: leastLoadedExecutive(store.leads, EXECUTIVES) }, store.leads, allRegistrations)
      updateDocument('cp_registrations', doc => REGISTRATIONS_STORE.upsert(doc, registration))
      if (lead) {
        updateDocument('leads', doc => RECORD_STORES.leads.add(doc, lead))
        announce(lead)
      }
      return registration
    },

    overrideRegistration: (registration, note) => {
      if (isPartnerRole || !canRegisterClients) return false
      const at = Date.now()
      const change = { note, by: user.name, at, leadId: newRecordId('L-') }
      const accepted = applyOverride(registration, change)
      if (!accepted) return false
      const lead = buildLeadFromRegistration(accepted, leastLoadedExecutive(store.leads, EXECUTIVES), cityOf(registration.partnerId), at)
      updateDocument('cp_registrations', doc => REGISTRATIONS_STORE.update(doc, registration.id, current => applyOverride(current, change)))
      updateDocument('leads', doc => RECORD_STORES.leads.add(doc, lead))
      announce(lead)
      return true
    },
  }
}
