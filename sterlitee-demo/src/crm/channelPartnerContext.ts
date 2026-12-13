import { createContext, useContext } from 'react'
import type { Empanelment, EmpanelmentForm, EmpanelmentStatus, Registration, RegistrationForm } from './channelPartners'

type Row = Record<string, any>

export type RegistrationPartner = { id: string; firm: string; city: string }

export type ChannelPartnersValue = {
  applications: Empanelment[]
  registrations: Registration[]
  partners: Row[]
  leads: Row[]
  // Set for the Channel Partner role: the firm every view is limited to.
  ownFirm: string | null
  submitApplication: (form: EmpanelmentForm) => void
  reviewApplication: (application: Empanelment, to: EmpanelmentStatus, note: string) => boolean
  registerClient: (form: RegistrationForm, partner: RegistrationPartner) => Registration | null
  overrideRegistration: (registration: Registration, note: string) => boolean
}

export const ChannelPartnersContext = createContext<ChannelPartnersValue | null>(null)

export function useChannelPartners(): ChannelPartnersValue {
  const value = useContext(ChannelPartnersContext)
  if (!value) throw new Error('ChannelPartnersContext missing')
  return value
}
