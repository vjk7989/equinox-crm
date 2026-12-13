import * as D from '../data'
import { validEmail, validPhone } from '../data/util'
import { isRecord } from './spec'
import { createOverlayStore, type OverlayDoc } from './overlay'

type Row = Record<string, any>

export const EMPANELMENT_STATUSES = ['Applied', 'Under review', 'Empanelled', 'Rejected', 'Suspended'] as const
export type EmpanelmentStatus = (typeof EMPANELMENT_STATUSES)[number]

export type Empanelment = {
  id: string
  firm: string
  contact: string
  phone: string
  email: string
  city: string
  rera: string
  pan: string
  gst: string
  address: string
  bankHolder: string
  ifsc: string
  commission: number
  projects: string[]
  status: EmpanelmentStatus
  partnerId: string
  note: string
  appliedBy: string
  appliedAt: number
  reviewedBy: string
  reviewedAt: number
}

export type EmpanelmentForm = {
  firm: string
  contact: string
  phone: string
  email: string
  city: string
  rera: string
  pan: string
  gst: string
  address: string
  bankHolder: string
  ifsc: string
  commission: string
  projects: string[]
}

export type RegistrationStatus = 'Accepted' | 'Duplicate'
export type RegistrationState = RegistrationStatus | 'Expired'
export type MatchKind = '' | 'lead' | 'registration'
export type MatchField = '' | 'phone' | 'email'

export type Registration = {
  id: string
  partnerId: string
  firm: string
  customerName: string
  phone: string
  email: string
  project: string
  config: string
  budget: number
  visitDate: string
  remarks: string
  status: RegistrationStatus
  registeredBy: string
  registeredAt: number
  onBehalf: boolean
  expiresAt: number
  leadId: string
  matchKind: MatchKind
  matchRef: string
  matchOwner: string
  matchField: MatchField
  overrideNote: string
  overriddenBy: string
}

export type RegistrationForm = {
  customerName: string
  phone: string
  email: string
  project: string
  config: string
  budget: string
  visitDate: string
  remarks: string
}

export type DuplicateMatch = { kind: Exclude<MatchKind, ''>; ref: string; owner: string; field: Exclude<MatchField, ''> }

export type CpEmpanelmentsDoc = OverlayDoc<Empanelment>
export type CpRegistrationsDoc = OverlayDoc<Registration>

export const REGISTRATION_VALIDITY_DAYS = 60
export const MAX_COMMISSION = 20
export const FRESH_LEAD_STATUS_ID = 'pre-fresh'
export const MAX_NOTE = 300

const DAY_MS = 86400000
const MAX_RECORDS = 400

export const REVIEW_TRANSITIONS: Record<EmpanelmentStatus, EmpanelmentStatus[]> = {
  Applied: ['Under review', 'Rejected'],
  'Under review': ['Empanelled', 'Rejected'],
  Empanelled: ['Suspended'],
  Suspended: ['Empanelled'],
  Rejected: ['Under review'],
}

export const NOTE_REQUIRED: EmpanelmentStatus[] = ['Rejected', 'Suspended']

export function transitionLabel(from: EmpanelmentStatus, to: EmpanelmentStatus): string {
  if (to === 'Under review') return from === 'Rejected' ? 'Reopen' : 'Start review'
  if (to === 'Empanelled') return from === 'Suspended' ? 'Reinstate' : 'Empanel'
  return to === 'Rejected' ? 'Reject' : 'Suspend'
}

export const STATUS_COLORS: Record<EmpanelmentStatus | RegistrationState, string> = {
  Applied: 'blue',
  'Under review': 'yellow',
  Empanelled: 'green',
  Rejected: 'red',
  Suspended: 'orange',
  Accepted: 'green',
  Duplicate: 'red',
  Expired: 'gray',
}

const RERA_PATTERN = /^[A-Z0-9]{6,20}$/
const PAN_PATTERN = /^[A-Z]{5}[0-9]{4}[A-Z]$/
const GST_PATTERN = /^[A-Z0-9]{15}$/
const IFSC_PATTERN = /^[A-Z]{4}0[A-Z0-9]{6}$/

export const normalizeFirm = (firm: string) => firm.trim().replace(/\s+/g, ' ').toLowerCase()
export const lastTenDigits = (phone: string) => phone.replace(/\D/g, '').slice(-10)

const cleanText = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const cleanStamp = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0)
const isOneOf = <TValue extends string>(options: readonly TValue[], value: unknown): value is TValue => typeof value === 'string' && (options as readonly string[]).includes(value)

function sanitizeEmpanelment(raw: unknown): Empanelment | null {
  if (!isRecord(raw)) return null
  const id = cleanText(raw.id, 60)
  const firm = cleanText(raw.firm, 120)
  if (!id || !firm || !isOneOf(EMPANELMENT_STATUSES, raw.status)) return null
  const commission = typeof raw.commission === 'number' && Number.isFinite(raw.commission) ? Math.min(Math.max(raw.commission, 0), 100) : 0
  const projects = Array.isArray(raw.projects) ? D.PROJECTS.filter(project => (raw.projects as unknown[]).includes(project)) : []
  return {
    id,
    firm,
    contact: cleanText(raw.contact, 100),
    phone: cleanText(raw.phone, 20),
    email: cleanText(raw.email, 120),
    city: cleanText(raw.city, 60),
    rera: cleanText(raw.rera, 20),
    pan: cleanText(raw.pan, 10),
    gst: cleanText(raw.gst, 15),
    address: cleanText(raw.address, 250),
    bankHolder: cleanText(raw.bankHolder, 100),
    ifsc: cleanText(raw.ifsc, 11),
    commission,
    projects,
    status: raw.status,
    partnerId: cleanText(raw.partnerId, 60),
    note: cleanText(raw.note, MAX_NOTE),
    appliedBy: cleanText(raw.appliedBy, 100),
    appliedAt: cleanStamp(raw.appliedAt),
    reviewedBy: cleanText(raw.reviewedBy, 100),
    reviewedAt: cleanStamp(raw.reviewedAt),
  }
}

function sanitizeRegistration(raw: unknown): Registration | null {
  if (!isRecord(raw)) return null
  const id = cleanText(raw.id, 60)
  const customerName = cleanText(raw.customerName, 100)
  if (!id || !customerName || !isOneOf(['Accepted', 'Duplicate'] as const, raw.status)) return null
  const budget = typeof raw.budget === 'number' && Number.isFinite(raw.budget) ? Math.min(Math.max(raw.budget, 0), 1e12) : 0
  const visitDate = cleanText(raw.visitDate, 10)
  return {
    id,
    partnerId: cleanText(raw.partnerId, 60),
    firm: cleanText(raw.firm, 120),
    customerName,
    phone: cleanText(raw.phone, 20),
    email: cleanText(raw.email, 120),
    project: isOneOf(D.PROJECTS, raw.project) ? raw.project : D.PROJECTS[0],
    config: isOneOf(D.CONFIGS, raw.config) ? raw.config : D.CONFIGS[0],
    budget,
    visitDate: /^\d{4}-\d{2}-\d{2}$/.test(visitDate) ? visitDate : '',
    remarks: cleanText(raw.remarks, 500),
    status: raw.status,
    registeredBy: cleanText(raw.registeredBy, 100),
    registeredAt: cleanStamp(raw.registeredAt),
    onBehalf: raw.onBehalf === true,
    expiresAt: cleanStamp(raw.expiresAt),
    leadId: cleanText(raw.leadId, 60),
    matchKind: isOneOf(['lead', 'registration'] as const, raw.matchKind) ? raw.matchKind : '',
    matchRef: cleanText(raw.matchRef, 60),
    matchOwner: cleanText(raw.matchOwner, 120),
    matchField: isOneOf(['phone', 'email'] as const, raw.matchField) ? raw.matchField : '',
    overrideNote: cleanText(raw.overrideNote, MAX_NOTE),
    overriddenBy: cleanText(raw.overriddenBy, 100),
  }
}

// ---- validation ----

export const BLANK_EMPANELMENT_FORM: EmpanelmentForm = { firm: '', contact: '', phone: '', email: '', city: '', rera: '', pan: '', gst: '', address: '', bankHolder: '', ifsc: '', commission: '', projects: [] }
export const BLANK_REGISTRATION_FORM: RegistrationForm = { customerName: '', phone: '', email: '', project: D.PROJECTS[0], config: D.CONFIGS[1], budget: '', visitDate: '', remarks: '' }

export function validateEmpanelment(form: EmpanelmentForm, existing: Empanelment[], ignoreId?: string): Record<string, string> {
  const errors: Record<string, string> = {}
  const others = existing.filter(item => item.id !== ignoreId && item.status !== 'Rejected')
  const rera = form.rera.trim().toUpperCase()
  const commission = Number(form.commission)
  if (!form.firm.trim()) errors.firm = 'Firm name is required'
  else if (others.some(item => normalizeFirm(item.firm) === normalizeFirm(form.firm))) errors.firm = 'An application for this firm already exists'
  if (!form.contact.trim()) errors.contact = 'Contact person is required'
  if (!form.phone.trim()) errors.phone = 'Phone is required'
  else if (!validPhone(form.phone.trim())) errors.phone = 'Enter a valid phone number (8 to 16 digits)'
  if (!form.email.trim()) errors.email = 'Email is required'
  else if (!validEmail(form.email.trim())) errors.email = 'Enter a valid email address'
  if (!form.city.trim()) errors.city = 'City is required'
  if (!rera) errors.rera = 'RERA agent registration number is required'
  else if (!RERA_PATTERN.test(rera)) errors.rera = 'Use 6 to 20 letters or digits, for example A51800012345'
  else if (others.some(item => item.rera.toUpperCase() === rera)) errors.rera = 'This RERA number is already on another application'
  if (!form.pan.trim()) errors.pan = 'PAN is required'
  else if (!PAN_PATTERN.test(form.pan.trim().toUpperCase())) errors.pan = 'PAN must look like ABCDE1234F'
  if (form.gst.trim() && !GST_PATTERN.test(form.gst.trim().toUpperCase())) errors.gst = 'GST number must be 15 letters or digits'
  if (!form.address.trim()) errors.address = 'Office address is required'
  if (form.ifsc.trim() && !IFSC_PATTERN.test(form.ifsc.trim().toUpperCase())) errors.ifsc = 'IFSC must look like HDFC0001234'
  if (form.ifsc.trim() && !form.bankHolder.trim()) errors.bankHolder = 'Account holder name is required when IFSC is given'
  if (!form.commission.trim() || !Number.isFinite(commission) || commission <= 0 || commission > MAX_COMMISSION) errors.commission = `Enter a commission between 0.1 and ${MAX_COMMISSION} percent`
  if (!form.projects.length) errors.projects = 'Select at least one project'
  return errors
}

export function validateRegistration(form: RegistrationForm, todayInput: string): Record<string, string> {
  const errors: Record<string, string> = {}
  if (!form.customerName.trim()) errors.customerName = 'Customer name is required'
  if (!form.phone.trim()) errors.phone = 'Phone is required'
  else if (!validPhone(form.phone.trim())) errors.phone = 'Enter a valid phone number (8 to 16 digits)'
  if (form.email.trim() && !validEmail(form.email.trim())) errors.email = 'Enter a valid email address'
  if (!(D.PROJECTS as readonly string[]).includes(form.project)) errors.project = 'Select a project'
  if (!(D.CONFIGS as readonly string[]).includes(form.config)) errors.config = 'Select a configuration'
  if (!(Number(form.budget) > 0)) errors.budget = 'Budget must be greater than 0'
  if (form.visitDate && form.visitDate < todayInput) errors.visitDate = 'Expected visit date cannot be in the past'
  return errors
}

export const reviewNoteError = (status: EmpanelmentStatus, note: string) => (NOTE_REQUIRED.includes(status) && !note.trim() ? 'A review note is required' : '')

// ---- empanelment mutations ----

export function buildEmpanelment(form: EmpanelmentForm, meta: { id: string; appliedBy: string; appliedAt: number }): Empanelment {
  return {
    id: meta.id,
    firm: form.firm.trim().replace(/\s+/g, ' '),
    contact: form.contact.trim(),
    phone: form.phone.trim(),
    email: form.email.trim(),
    city: form.city.trim(),
    rera: form.rera.trim().toUpperCase(),
    pan: form.pan.trim().toUpperCase(),
    gst: form.gst.trim().toUpperCase(),
    address: form.address.trim(),
    bankHolder: form.bankHolder.trim(),
    ifsc: form.ifsc.trim().toUpperCase(),
    commission: Number(form.commission),
    projects: D.PROJECTS.filter(project => form.projects.includes(project)),
    status: 'Applied',
    partnerId: '',
    note: '',
    appliedBy: meta.appliedBy,
    appliedAt: meta.appliedAt,
    reviewedBy: '',
    reviewedAt: 0,
  }
}

export type ReviewChange = { to: EmpanelmentStatus; note: string; reviewer: string; at: number; partnerId: string }

// Ids and timestamps arrive in `change` so a replayed mutation stays deterministic.
export const applyReview = (current: Empanelment, change: ReviewChange): Empanelment | null =>
  REVIEW_TRANSITIONS[current.status].includes(change.to) && !reviewNoteError(change.to, change.note)
    ? { ...current, status: change.to, note: change.note.trim().slice(0, MAX_NOTE), reviewedBy: change.reviewer, reviewedAt: change.at, partnerId: change.to === 'Empanelled' ? current.partnerId || change.partnerId : current.partnerId }
    : null

export function findPartnerFor(application: Pick<Empanelment, 'partnerId' | 'firm'>, partners: Row[]): Row | undefined {
  return (application.partnerId ? partners.find(partner => partner.id === application.partnerId) : undefined) ?? partners.find(partner => normalizeFirm(String(partner.firm ?? '')) === normalizeFirm(application.firm))
}

export const isPartnerApplication = (application: Pick<Empanelment, 'partnerId' | 'firm'>, partner: Row) => (application.partnerId ? application.partnerId === partner.id : false) || normalizeFirm(application.firm) === normalizeFirm(String(partner.firm))

export function buildPartnerRecord(application: Empanelment, partnerId: string): Row {
  return { id: partnerId, firm: application.firm, contact: application.contact, rera: application.rera, city: application.city, leads: 0, bookings: 0, commission: application.commission }
}

// Empanelled firms stay visible as partner records even where the partner row only lives in another browser.
export function partnersWithEmpanelled(partners: Row[], applications: Empanelment[]): Row[] {
  const missing = applications
    .filter(application => (application.status === 'Empanelled' || application.status === 'Suspended') && application.partnerId && !findPartnerFor(application, partners))
    .map(application => buildPartnerRecord(application, application.partnerId))
  return missing.length ? [...partners, ...missing] : partners
}

export const canRegister = (application: Empanelment | undefined): application is Empanelment => application?.status === 'Empanelled'

// ---- registrations ----

export const expiryOf = (registeredAt: number) => registeredAt + REGISTRATION_VALIDITY_DAYS * DAY_MS
export const isActiveRegistration = (registration: Registration, now: number) => registration.status === 'Accepted' && registration.expiresAt > now
export const registrationState = (registration: Registration, now: number): RegistrationState => (registration.status === 'Accepted' && registration.expiresAt <= now ? 'Expired' : registration.status)
export const daysLeft = (registration: Registration, now: number) => Math.max(0, Math.ceil((registration.expiresAt - now) / DAY_MS))

export function findDuplicate(form: Pick<RegistrationForm, 'phone' | 'email'>, leads: Row[], registrations: Registration[], now: number): DuplicateMatch | null {
  const phone = lastTenDigits(form.phone)
  const email = form.email.trim().toLowerCase()
  const matchField = (candidatePhone: string, candidateEmail: string): Exclude<MatchField, ''> | '' => (phone && lastTenDigits(candidatePhone) === phone ? 'phone' : email && candidateEmail.trim().toLowerCase() === email ? 'email' : '')
  for (const lead of leads) {
    const field = matchField(String(lead.phone ?? ''), String(lead.email ?? ''))
    if (field) return { kind: 'lead', ref: String(lead.id), owner: String(lead.partner || lead.exec || 'Unassigned'), field }
  }
  for (const registration of registrations) {
    if (!isActiveRegistration(registration, now)) continue
    const field = matchField(registration.phone, registration.email)
    if (field) return { kind: 'registration', ref: registration.id, owner: registration.firm, field }
  }
  return null
}

export function leastLoadedExecutive(leads: Row[], executives: readonly string[]): string {
  const load = new Map(executives.map(name => [name, 0]))
  for (const lead of leads) if (load.has(lead.exec)) load.set(lead.exec, (load.get(lead.exec) ?? 0) + 1)
  return executives.reduce((best, name) => ((load.get(name) ?? 0) < (load.get(best) ?? 0) ? name : best), executives[0] ?? '')
}

export type RegistrationMeta = { id: string; leadId: string; at: number; actor: string; onBehalf: boolean; partner: { id: string; firm: string; city: string }; executive: string }

export function buildLeadFromRegistration(registration: Registration, executive: string, city: string, at: number): Row {
  return { id: registration.leadId, name: registration.customerName, phone: registration.phone, email: registration.email, source: 'Channel Partner', budget: registration.budget, config: registration.config, project: registration.project, status: FRESH_LEAD_STATUS_ID, exec: executive, city, created: new Date(at).toISOString(), partner: registration.firm }
}

// Decides Accepted or Duplicate once, at submit time; the result is what gets persisted.
export function decideRegistration(form: RegistrationForm, meta: RegistrationMeta, leads: Row[], registrations: Registration[]): { registration: Registration; lead: Row | null } {
  const match = findDuplicate(form, leads, registrations, meta.at)
  const base: Registration = {
    id: meta.id,
    partnerId: meta.partner.id,
    firm: meta.partner.firm,
    customerName: form.customerName.trim(),
    phone: form.phone.trim(),
    email: form.email.trim(),
    project: form.project,
    config: form.config,
    budget: Number(form.budget),
    visitDate: form.visitDate,
    remarks: form.remarks.trim(),
    status: match ? 'Duplicate' : 'Accepted',
    registeredBy: meta.actor,
    registeredAt: meta.at,
    onBehalf: meta.onBehalf,
    expiresAt: match ? 0 : expiryOf(meta.at),
    leadId: match ? '' : meta.leadId,
    matchKind: match?.kind ?? '',
    matchRef: match?.ref ?? '',
    matchOwner: match?.owner ?? '',
    matchField: match?.field ?? '',
    overrideNote: '',
    overriddenBy: '',
  }
  return { registration: base, lead: match ? null : buildLeadFromRegistration(base, meta.executive, meta.partner.city, meta.at) }
}

export type OverrideChange = { note: string; by: string; at: number; leadId: string }

export const applyOverride = (current: Registration, change: OverrideChange): Registration | null =>
  current.status === 'Duplicate' && change.note.trim()
    ? { ...current, status: 'Accepted', expiresAt: expiryOf(change.at), leadId: change.leadId, overrideNote: change.note.trim().slice(0, MAX_NOTE), overriddenBy: change.by }
    : null

// What a viewer is allowed to learn about the record that blocked a duplicate.
export function ownerLabel(registration: Registration, viewerFirm: string | null): string {
  if (!registration.matchKind) return ''
  if (viewerFirm === null) return registration.matchKind === 'lead' ? `Lead ${registration.matchRef} · ${registration.matchOwner}` : `Registration ${registration.matchRef} · ${registration.matchOwner}`
  if (registration.matchOwner === viewerFirm) return 'Your firm already holds this client'
  return registration.matchKind === 'lead' ? 'Already in Sterlitee records' : 'Registered by another channel partner'
}

// ---- seed data ----

const BASE = Math.floor(Date.now() / DAY_MS) * DAY_MS + 5 * 3600000
const daysAgo = (days: number) => BASE - days * DAY_MS
const dateInput = (days: number) => new Date(BASE + days * DAY_MS).toISOString().slice(0, 10)
const REVIEWER = 'Aditya Rane'
const ADMIN = 'Sales Admin'
const PANS = ['AABFS4721K', 'AAGFO8832L', 'AAECL5190M', 'AAHPD3347N', 'AAJFS6615P', 'AABCK2284R', 'AAKFM9403Q', 'AAMFR1156T']

const partnerAt = (index: number) => D.partners[index]
const leadsOf = (partner: D.Partner) => D.leads.filter(lead => lead.source === 'Channel Partner' && lead.partner === partner.firm)
const PARTNER_WITH_LEADS = D.partners.slice(1).find(partner => leadsOf(partner).length) ?? partnerAt(1)
const seedApplication = (id: string, partner: D.Partner | null, overrides: Partial<Empanelment>): Empanelment => ({
  id,
  firm: partner?.firm ?? '',
  contact: partner?.contact ?? '',
  phone: '+91 98200 ' + String(10000 + Number(id.slice(-2)) * 137).slice(0, 5),
  email: partner ? partner.firm.toLowerCase().replace(/[^a-z]+/g, '') + '@gmail.com' : '',
  city: partner?.city ?? '',
  rera: partner?.rera ?? '',
  pan: '',
  gst: '',
  address: '',
  bankHolder: partner?.firm ?? '',
  ifsc: '',
  commission: partner?.commission ?? 2,
  projects: [...D.PROJECTS],
  status: 'Applied',
  partnerId: '',
  note: '',
  appliedBy: ADMIN,
  appliedAt: 0,
  reviewedBy: '',
  reviewedAt: 0,
  ...overrides,
})

export const SEED_EMPANELMENTS: Empanelment[] = [
  seedApplication('EMP-1001', partnerAt(0), { pan: PANS[0], gst: '27AABFS4721K1Z5', address: 'Shop 4, Ganga Arcade, Hinjewadi Phase 1, Pune 411057', ifsc: 'HDFC0001234', status: 'Empanelled', partnerId: partnerAt(0).id, appliedAt: daysAgo(210), reviewedBy: REVIEWER, reviewedAt: daysAgo(204), note: 'Documents verified. Empanelled for all projects.' }),
  seedApplication('EMP-1002', PARTNER_WITH_LEADS, { pan: PANS[1], address: '12, Lotus Business Park, Andheri East, Mumbai 400069', ifsc: 'ICIC0004521', projects: [D.PROJECTS[1], D.PROJECTS[3]], status: 'Empanelled', partnerId: PARTNER_WITH_LEADS.id, appliedAt: daysAgo(160), reviewedBy: REVIEWER, reviewedAt: daysAgo(155) }),
  seedApplication('EMP-1003', partnerAt(2), { pan: PANS[2], gst: '27AAECL5190M1ZQ', address: 'Office 7, Kalyani Corner, Kalyani Nagar, Pune 411006', projects: [D.PROJECTS[0], D.PROJECTS[2]], status: 'Empanelled', partnerId: partnerAt(2).id, appliedAt: daysAgo(120), reviewedBy: ADMIN, reviewedAt: daysAgo(118) }),
  seedApplication('EMP-1004', partnerAt(3), { pan: PANS[3], address: 'Gala 21, Majiwada, Thane 400601', ifsc: 'SBIN0002788', status: 'Suspended', partnerId: partnerAt(3).id, appliedAt: daysAgo(180), reviewedBy: REVIEWER, reviewedAt: daysAgo(9), note: 'Suspended pending clarification on a disputed client claim.' }),
  seedApplication('EMP-1005', null, { firm: 'Kesar Property Consultants', contact: 'Imran Qureshi', phone: '+91 98220 41877', email: 'imran@kesarproperty.in', city: 'Pune', rera: 'A52100078134', pan: PANS[4], address: '3rd Floor, Sai Plaza, Baner Road, Pune 411045', bankHolder: 'Kesar Property Consultants', ifsc: 'KKBK0001790', commission: 2, projects: [D.PROJECTS[0], D.PROJECTS[2]], appliedAt: daysAgo(2), appliedBy: 'Imran Qureshi' }),
  seedApplication('EMP-1006', null, { firm: 'BlueNest Realty LLP', contact: 'Sonal Deshpande', phone: '+91 98900 32561', email: 'sonal@bluenestrealty.in', city: 'Navi Mumbai', rera: 'A51700093320', pan: PANS[5], gst: '27AABCK2284R1ZV', address: 'B-204, Palm Beach Galleria, Vashi, Navi Mumbai 400703', bankHolder: 'BlueNest Realty LLP', ifsc: 'UTIB0000345', commission: 2.5, projects: [D.PROJECTS[1], D.PROJECTS[3]], status: 'Under review', appliedAt: daysAgo(6), appliedBy: ADMIN, reviewedBy: REVIEWER, reviewedAt: daysAgo(3), note: 'Waiting for the GST certificate copy.' }),
  seedApplication('EMP-1007', null, { firm: 'Greenfield Estates', contact: 'Harish Mane', phone: '+91 97300 55612', email: 'harish@greenfieldestates.in', city: 'Thane', rera: 'A51700011209', pan: PANS[6], address: 'Shop 9, Hiranandani Estate, Ghodbunder Road, Thane 400607', commission: 3, projects: [D.PROJECTS[3]], status: 'Rejected', appliedAt: daysAgo(30), appliedBy: 'Harish Mane', reviewedBy: REVIEWER, reviewedAt: daysAgo(24), note: 'RERA registration could not be verified on the MahaRERA portal.' }),
  seedApplication('EMP-1008', partnerAt(4), { pan: PANS[7], address: 'Unit 5, Orchid Heights, Balewadi High Street, Pune 411045', status: 'Under review', appliedAt: daysAgo(4), appliedBy: partnerAt(4).contact, reviewedBy: REVIEWER, reviewedAt: daysAgo(1) }),
]

const seedRegistration = (id: string, partner: D.Partner, lead: D.Lead | undefined, days: number, overrides: Partial<Registration>): Registration => ({
  id,
  partnerId: partner.id,
  firm: partner.firm,
  customerName: lead?.name ?? 'Walk-in client',
  phone: lead?.phone ?? '',
  email: lead?.email ?? '',
  project: lead?.project ?? D.PROJECTS[0],
  config: lead?.config ?? D.CONFIGS[1],
  budget: lead?.budget ?? 8000000,
  visitDate: '',
  remarks: '',
  status: 'Accepted',
  registeredBy: partner.contact,
  registeredAt: daysAgo(days),
  onBehalf: false,
  expiresAt: expiryOf(daysAgo(days)),
  leadId: lead?.id ?? '',
  matchKind: '',
  matchRef: '',
  matchOwner: '',
  matchField: '',
  overrideNote: '',
  overriddenBy: '',
  ...overrides,
})

const demoLeads = leadsOf(D.DEMO_PARTNER)
const otherLeads = leadsOf(PARTNER_WITH_LEADS)
const ownedLead = D.leads.find(lead => lead.source !== 'Channel Partner' && lead.exec === D.DEMO_EXEC)

export const SEED_REGISTRATIONS: Registration[] = [
  seedRegistration('REG-2001', D.DEMO_PARTNER, demoLeads[0], 8, { visitDate: dateInput(5), remarks: 'Family visit planned on a weekend.' }),
  seedRegistration('REG-2002', D.DEMO_PARTNER, demoLeads[1], 33, { remarks: 'Looking for a higher floor.' }),
  seedRegistration('REG-2003', D.DEMO_PARTNER, demoLeads[2], 74, { remarks: 'Registered before the Diwali campaign.' }),
  seedRegistration('REG-2004', PARTNER_WITH_LEADS, otherLeads[0], 15, {}),
  seedRegistration('REG-2005', D.DEMO_PARTNER, undefined, 3, { customerName: 'Vivek Anand', phone: otherLeads[0]?.phone ?? '', email: 'vivek.anand@gmail.com', project: otherLeads[0]?.project ?? D.PROJECTS[0], status: 'Duplicate', expiresAt: 0, leadId: '', matchKind: 'registration', matchRef: 'REG-2004', matchOwner: PARTNER_WITH_LEADS.firm, matchField: 'phone', remarks: 'Met at the Hinjewadi expo.' }),
  seedRegistration('REG-2006', partnerAt(2), undefined, 5, { customerName: 'Pallavi Sathe', phone: ownedLead?.phone ?? '', email: ownedLead?.email ?? '', project: ownedLead?.project ?? D.PROJECTS[0], config: ownedLead?.config ?? D.CONFIGS[1], status: 'Duplicate', expiresAt: 0, leadId: '', matchKind: 'lead', matchRef: ownedLead?.id ?? '', matchOwner: ownedLead?.exec ?? 'Unassigned', matchField: 'phone' }),
]

export const EMPANELMENTS_STORE = createOverlayStore<Empanelment>({ storageKey: 'sterlitee.cp_empanelments', seed: SEED_EMPANELMENTS, sanitize: sanitizeEmpanelment, maxRecords: MAX_RECORDS })
export const REGISTRATIONS_STORE = createOverlayStore<Registration>({ storageKey: 'sterlitee.cp_registrations', seed: SEED_REGISTRATIONS, sanitize: sanitizeRegistration, maxRecords: MAX_RECORDS })

export const CP_EMPANELMENTS_SPEC = EMPANELMENTS_STORE.spec
export const CP_REGISTRATIONS_SPEC = REGISTRATIONS_STORE.spec
