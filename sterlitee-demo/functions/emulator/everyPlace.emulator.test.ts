// An erase must leave a person nowhere in the database, except where the admin was told a record is kept.
// The list of collections comes from the code and firestore.rules: a new one fails the first test until PLACES says what of a
// customer it can hold. Every write is seen, and the real triggers run on it as Firestore would run them.
// Lives in functions/emulator. Run from sterlitee-demo:
//   npx firebase emulators:exec --only firestore --project demo-regal-park "npx vitest run --config vitest.emulator.config.mjs everyPlace"
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import net from 'node:net'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type Row = Record<string, any>
const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const PHONE = '9876543210', EMAIL = 'zubaida.q@y.com', FIRST = 'Zubaida', LAST = 'Qureshimaa', NAME = `${FIRST} ${LAST}`
const ADMIN = 'adm@x.com', SECOND = 'two@x.com', EXEC = 'exec@x.com', PROJECT = 'Park'
const at = '2026-01-05T06:00:00.000Z', ms = Date.parse(at)

// ---------------------------------------------------------------- what each collection can hold of a customer
// by code: the code itself writes the details there. typed: a person can type them into a free-text field there.
type Place = { by: 'code' | 'typed'; rows: Record<string, Row> } | { none: string }
const code = (rows: Record<string, Row>): Place => ({ by: 'code', rows })
const typed = (rows: Record<string, Row>): Place => ({ by: 'typed', rows })
const called = `Call ${NAME} on 98765 43210`
const PLACES: Record<string, Place> = {
  // Read by the erase, written only by the legal module. Once that is here, say what of a customer they hold.
  ...(existsSync(fileURLToPath(new URL('../src/legal', import.meta.url))) ? {} : Object.fromEntries(['legal_cases', 'legal_docs'].map(name => [name, { none: 'Nothing writes it here.' }]))),
  crm_leads: code({ l1: { name: NAME, phone: `+91 ${PHONE}`, phoneKey: PHONE, altPhone: '', email: 'Zubaida.Q@Y.com', city: 'Pune', status: 'interested', exec: 'Exec', execEmail: EXEC, project: PROJECT, remarks: called, custom: { spouse: NAME }, created: at, updatedBy: ADMIN } }),
  crm_customers: code({
    c1: { applicants: [{ name: NAME, phone: PHONE, email: EMAIL, pan: 'ABCDE1234F', address: 'Pune' }], phones: [PHONE], pans: ['ABCDE1234F'], leadId: 'l1', dealIds: ['d2'], execEmail: EXEC, archived: false },
    c2: { applicants: [{ name: NAME, phone: PHONE, email: EMAIL }, { name: 'Kiran', phone: '9000000001', email: 'k@y.com' }], phones: [PHONE, '9000000001'], pans: [], leadId: 'l1', dealIds: [], execEmail: EXEC, archived: false },
  }),
  crm_deals: code({
    d1: { leadId: 'l1', customer: NAME, phone: PHONE, email: EMAIL, unit: 'V1', unitId: 'u1', stage: 'Enquiry', value: 100, project: PROJECT, notes: called, execEmail: EXEC, created: at },
    d2: { leadId: 'l1', customer: NAME, phone: PHONE, unit: 'V2', unitId: 'u2', stage: 'Enquiry', value: 100, project: PROJECT, execEmail: EXEC, created: at },
  }),
  'crm_deals/negotiations': typed({ 'd1/n1': { price: 100, discount: 1, approver: ADMIN, note: called, by: EXEC, created: at } }),
  crm_visits: code({ v1: { leadId: 'l1', lead: NAME, phone: PHONE, project: PROJECT, exec: 'Exec', execEmail: EXEC, when: at, status: 'Scheduled', notes: called } }),
  crm_tasks: code({
    t1: { leadId: 'l1', lead: NAME, title: `Follow up with ${NAME}`, notes: called, status: 'Open', kind: 'call', start: at, exec: 'Exec', execEmail: EXEC },
    // Site, service and workflow tasks have no lead.
    t2: { title: `Handover for ${NAME}`, notes: called, status: 'Open', kind: 'manual', start: at, exec: 'Exec', execEmail: EXEC },
  }),
  'crm_tasks/comments': typed({ 't1/c1': { text: called, by: EXEC, byName: 'Exec', at } }),
  'crm_tasks/history': code({ 't1/h0': { at, by: EXEC, kind: 'updated', changes: { lead: { from: '', to: NAME } } } }),
  lead_activities: code({ a1: { lead_id: 'l1', at, kind: 'note', author_email: EXEC, author_name: 'Exec', body: called, meta: { from: NAME }, edited_at: null } }),
  crm_calls: code({ k1: { leadId: 'l1', lead: NAME, customerNumber: `91${PHONE}`, status: 'answered', direction: 'outbound', recordingUrl: 'https://x/r.mp3', execEmail: EXEC, at } }),
  notifications: code({
    n1: { toEmail: EXEC, kind: 'lead_assigned', leadId: 'l1', title: `New lead ${NAME}`, at, read: false },
    // collectionAlerts.ts: a payment alert has no lead.
    n2: { toEmail: EXEC, kind: 'payment_overdue', leadId: '', title: `${NAME}: payment overdue`, at, read: false },
  }),
  mail_outbox: code({
    m1: { leadId: 'l1', to: EMAIL, category: 'utility', subject: 'Your visit', body: `Dear ${NAME}`, context: { name: NAME }, dedupeKey: 'm1', status: 'sent', sendAfter: 0 },
    // demands.ts: a payment reminder names the customer record, not the lead.
    m2: { customerId: 'c1', to: 'Zubaida.Q@y.com', category: 'utility', subject: 'Payment reminder', body: 'Dear {{name}}', context: { name: NAME }, dedupeKey: 'm2', status: 'sent', sendAfter: 0 },
    m3: { leadId: '', customerId: 'c1', staff: true, to: EXEC, category: 'utility', subject: `${NAME}: payment overdue`, body: 'Overdue', context: {}, dedupeKey: 'm3', status: 'sent', sendAfter: 0 },
  }),
  wa_messages: code({ w1: { leadId: 'l1', from: `91${PHONE}`, to: '', phoneKey: PHONE, direction: 'in', type: 'text', text: `I am ${NAME}`, at } }),
  wa_outbox: code({ o1: { leadId: 'l1', to: `91${PHONE}`, template: { name: 'hi', params: [NAME] }, status: 'sent', sendAfter: 0, dedupeKey: 'o1' } }),
  wa_bot_sessions: code({ [PHONE]: { leadId: 'l1', step: 'menu', at } }),
  wa_stats: code({ '2026-01-05': { recipients: { [`91${PHONE}`]: true } } }),
  wa_optouts: code({ [PHONE]: { phoneKey: PHONE, leadId: 'l1', at, source: 'inbound' } }),
  gre_checkins: code({ g1: { entryId: 'g1', category: 'customer', name: NAME, mobile: PHONE, email: EMAIL, address: 'Pune', leadId: 'l1', remarks: called, date: '2026-01-05' } }),
  meta_leads: code({ ml1: { leadId: 'l1', name: NAME, phone: `+91${PHONE}`, email: EMAIL, status: 'created', at } }),
  questionnaire_responses: code({ q1: { respondent: { name: NAME, phone: PHONE, email: EMAIL }, answers: { why: called }, at } }),
  partner_registrations: code({ r1: { partnerId: 'p1', partnerName: 'Partner', customerName: NAME, phone: PHONE, phoneKey: PHONE, email: EMAIL, project: PROJECT, leadId: 'l1', status: 'protected', at } }),
  partner_keys: code({ [`phone-${PHONE}`]: { partnerId: 'p1', registrationId: 'r1', at } }),
  privacy_consents: code({ pc1: { phoneKey: PHONE, email: EMAIL, purpose: 'marketing', channel: 'phone', proof: called, at } }),
  approvals: code({
    // partners/attribution.ts writes the customer's name; a discount or a refund carries what staff typed.
    ap1: { type: 'attribution', subjectId: 'at1', amount: 0, status: 'approved', requestedBy: EXEC, approverEmails: [], approverRoles: ['admin'], steps: [], log: [{ at: ms, by: EXEC, action: 'submit', note: `Partner of ${NAME}: company to Partner. ok` }] },
    ap2: { type: 'discount', subjectId: 'd1', amount: 5, status: 'approved', requestedBy: EXEC, approverEmails: [], approverRoles: ['admin'], steps: [], note: called, log: [{ at: ms, by: EXEC, action: 'submit', note: called }] },
  }),
  attribution_log: typed({ at1: { leadId: 'l1', from: '', to: 'p1', partnerId: 'p1', reason: called, status: 'approved', requestedBy: EXEC, at } }),
  crm_bookings: typed({ 'B-d2': { number: 'BK/1', dealId: 'd2', unitId: 'u2', customerId: 'c1', bookedOn: '2026-01-05', agreedValuePaise: 100, status: 'cancelled', cancelReason: called, execEmail: EXEC, projectId: PROJECT, entityId: 'sterlitee-developers-llp', archived: true } }),
  'crm_bookings/log': { none: 'Steps, villa ids and staff only.' },
  crm_payments: code({ 'd2-m1': { dealId: 'd2', bookingId: 'B-d2', customerId: 'c1', booking: 'V2', customer: NAME, milestone: 'Booking', due: '2026-01-05', amount: 100, paid: 0, status: 'Due', mode: '', execEmail: EXEC } }),
  crm_receipts: typed({ rc1: { number: 'R/1', bookingId: 'B-d2', customerId: 'c1', amountPaise: 100, mode: 'UPI', reference: `${PHONE}@upi`, allocations: [], status: 'active', receivedOn: '2026-01-05', execEmail: EXEC } }),
  'crm_receipts/applications': { none: 'Amounts, row ids and the staff member only.' },
  crm_demands: { none: 'Ids, amounts and dates only; the name is in the PDF.' },
  crm_refunds: typed({ rf1: { bookingId: 'B-d2', customerId: 'c1', amountPaise: 100, status: 'paid', reason: called, requestedBy: EXEC, reference: 'N1' } }),
  // crmDocuments.ts stores each applicant whose papers were missing as "<name>: <paper>".
  crm_documents: code({ 'B-d2_allotment_v1': { kind: 'allotment', templateId: 'allotment', bookingId: 'B-d2', customerId: 'c1', number: 'D/1', version: 1, kycWarning: true, kycMissing: [`${NAME}: PAN`], pdfPath: 'x.pdf', archived: false } }),
  crm_design_changes: typed({ dc1: { bookingId: 'B-d2', customerId: 'c1', request: called, status: 'requested', requestedBy: EMAIL, history: [{ at, by: EMAIL, action: 'requested' }], projectId: PROJECT, archived: false } }),
  crm_service_requests: typed({ s1: { number: 'S/1', kind: 'defect', description: called, bookingId: 'B-d2', customerId: 'c1', status: 'closed', source: 'portal', createdBy: EMAIL, history: [{ at, by: EMAIL, action: 'created', note: called }], archived: false } }),
  crm_commissions: typed({ 'C-B-d2': { bookingId: 'B-d2', partnerId: 'p1', projectId: PROJECT, entityId: 'sterlitee-developers-llp', kind: 'accrual', status: 'reversed', accruedPaise: 0, fy: '2025-26', ruleSnapshot: { id: 'r', kind: 'percent', basis: 'agreement', rateBp: 200, partnerId: '*', projectId: '*', active: true }, villaCountInFy: 1, payoutId: '', archived: false, disputed: true, disputeReason: called, disputedBy: EXEC, disputedAt: at } }),
  crm_bank_lines: code({ b1: { accountId: 'a', statementId: 's', date: '2026-01-05', direction: 'credit', amountPaise: 100, narration: `UPI/${NAME}/${PHONE}@upi`, status: 'ignored', log: [{ at: ms, by: ADMIN, action: 'ignored', reason: called }] } }),
  unit_events: typed({ ue1: { unitId: 'u2', kind: 'status', from: 'hold', to: 'available', by: EXEC, at: ms, reason: called } }),
  crm_units: typed({ u2: { unitNo: 'V2', project: PROJECT, status: 'Available', updatedBy: EXEC } , u1: { unitNo: 'V1', project: PROJECT, status: 'Available', restriction: { typeId: 'legal', reason: called, by: EXEC, at: ms }, updatedBy: EXEC } }),
  cost_sheets: { none: 'Priced from the villa; the buyer is not on it.' },
  workflow_runs: typed({ wr1: { workflowId: 'wf', workflowVersion: 1, name: 'Handover', title: `Handover to ${NAME}`, values: { projectId: PROJECT, departmentId: '', priority: '', amount: 0 }, steps: [{ title: 'Keys', status: 'done', note: called }], index: 1, status: 'done', startedBy: EXEC, people: [EXEC] } }),
  work_reports: typed({ [`${EXEC}_2026-01-05`]: { email: EXEC, date: '2026-01-05', done: called, pending: '', version: 2, revisions: [{ done: called, at }] } }),
  task_recurrences: typed({ tr1: { title: `Daily call to ${NAME}`, notes: called, kind: 'call', priority: 'normal', leadId: 'l1', frequency: 'daily', interval: 1, startDate: '2026-01-05', endDate: '', time: '10:00', people: [EXEC], departmentId: '', projectId: PROJECT, approvalRequired: false, paused: false, lastDate: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10), version: 1, createdBy: EXEC } }),
  // userViews.ts keeps the search words of a saved view.
  user_views: typed({ uid1: { views: [{ id: '1', name: `${FIRST}'s records`, page: 'leads', filters: { q: PHONE, status: '', view: '', custom: {} } }] } }),
  // The arrays the records lived in before m0 copied them out. m0 never writes to shared_documents, so the old copies stay.
  shared_documents: code({
    access: { doc: { users: [ADMIN, SECOND, EXEC].map(email => ({ email, name: email, roleId: email === EXEC ? 'executive' : 'admin', status: 'Active' })) } },
    leads: { doc: { added: [{ id: 'l1', name: NAME, phone: PHONE, email: EMAIL }], edits: {} } },
    tasks: { doc: { added: [{ id: 't1', title: called, lead: NAME }], edits: {} } },
  }),

  allowlist: { none: 'Staff.' }, activity_log: { none: 'Staff sign-ins, counts of rows and record ids.' }, export_log: { none: 'Staff and counts.' }, export_limits: { none: 'Staff and counts.' },
  settings_audit: { none: 'Settings.' }, calendar_sync: { none: 'A cursor.' }, command_summary: { none: 'Counts and amounts.' }, crm_bank_statements: { none: 'File name and counts.' },
  mail_optouts: { none: 'Keyed by a hash of the address.' }, mail_stats: { none: 'Counts.' }, wa_templates: { none: 'Message texts with blanks.' }, wa_bulk_jobs: { none: 'Filters and counts.' }, wa_dedupe: { none: 'Hashes.' },
  task_escalations: { none: 'Steps and staff emails.' }, workflows: { none: 'Definitions.' }, 'workflows/versions': { none: 'Definitions.' }, gre_requests: { none: 'Entry number and host.' }, gre_counters: { none: 'Counts.' }, crm_call_locks: { none: 'Staff and lead ids.' },
  milestone_certs: { none: 'Building stages.' }, price_history: { none: 'Prices.' }, number_counters: { none: 'Counts.' }, migrations: { none: 'Markers.' }, integrations: { none: 'Keys and status.' }, portal_config: { none: 'Settings.' }, shared_public: { none: 'Settings.' }, usernames: { none: 'Staff and partners.' },
  user_sessions: { none: 'Staff devices.' }, 'user_sessions/devices': { none: 'Staff devices.' }, lead_partners: { none: 'Lead and partner ids.' }, report_runs: { none: 'Schedule and file path.' }, report_schedules: { none: 'Staff and blocks.' },
  privacy_requests: { none: 'Emptied when settled; checked by every run below.' }, privacy_log: { none: 'Masked.' }, privacy_settings: { none: 'Settings.' },
  // Legal registers are evidence: kept, and listed when linked to them or naming them.
  legal_docs: typed({ ld1: { title: `Agreement with ${NAME}`, links: [{ kind: 'customer', id: 'c1' }], restricted: false }, ld2: { title: `Papers of ${NAME}`, links: [], restricted: false } }),
  legal_cases: typed({ lc1: { title: `${NAME} and the builder`, status: 'closed', links: [{ kind: 'customer', id: 'c1' }], hearings: [], restricted: false } }),
  legal_obligations: typed({ lo1: { title: called, status: 'open', dueDate: '2099-01-01', links: [], restricted: false } }),
  legal_settings: { none: 'Settings.' }, legal_access_log: { none: 'Staff and record ids.' }, legal_reminders: { none: 'Record ids, dates and staff.' },
  legal: { none: 'Not a collection: a file folder.' }, privacy_check: { none: 'Not a collection: a notification kind.' }, legal_reminder: { none: 'Not a collection: a notification kind.' },
  // Purchase papers: kept, and listed when a name, number or email is in them.
  requisitions: typed({ q1: { purpose: `Tiles asked for by ${NAME}`, status: 'approved' } }),
  rfqs: typed({ f1: { notes: called, status: 'sent' } }),
  quotes: typed({ u1: { notes: `Deliver to ${NAME}` } }),
  purchase_orders: typed({ po1: { notes: called, status: 'draft' } }),
  'purchase_orders/versions': typed({ 'po1/1': { notes: `Site contact ${NAME}`, revision: 1 } }),
  grns: typed({ g1: { notes: `Received by ${NAME}`, status: 'inspected' } }),
  stock_moves: typed({ sm1: { note: `${NAME}: two bags`, kind: 'issue' } }),
  stock_keys: typed({ [`${EXEC}_k1`]: { input: JSON.stringify(['issue', called]), at } }),
  vendor_kyc: typed({ ve1: { status: 'pending', docs: [{ name: `${NAME} id.pdf` }] } }),
  procurement_settings: { none: 'Settings.' }, proc_items: { none: 'Materials.' }, stock_levels: { none: 'Quantities.' }, vendors: { none: 'Not a collection: a file folder.' },
  // Site records: kept, and listed when a name, number or email is in them.
  con_schedules: typed({ sch1: { notes: `${NAME} wants it early` } }),
  con_old_plans: typed({ old1: { notes: called } }),
  con_reports: typed({ rep1: { work: `${NAME} visited the site` } }),
  con_drawings: typed({ drw1: { title: `Changes asked by ${NAME}` } }),
  con_inspections: typed({ ins1: { notes: called } }),
  con_snags: typed({ sn1: { title: `${NAME} says the tap leaks` } }),
  con_settings: { none: 'Settings.' }, con_alerts: { none: 'Markers: stage ids and dates.' }, construction: { none: 'Not a collection: a file folder.' },
  ...Object.fromEntries(['crm_partners', 'crm_channel_partners', 'crm_commission_partners', 'partner_logins', 'partner_access_log', 'agency_claims', 'agency_contracts', 'agency_targets'].map(name => [name, { none: 'Partners and agencies: business contacts, never erased here.' }])),
  ...Object.fromEntries(['crm_vendors', 'crm_bills', 'crm_bill_keys', 'crm_bill_slots', 'crm_vendor_payments', 'crm_vendor_payment_locks', 'crm_budgets', 'crm_cash_items', 'crm_loans', 'crm_commission_payouts', 'finance_exports'].map(name => [name, { none: 'Suppliers, partners and company money.' }])),
  ...Object.fromEntries(['meta_ad_stats', 'meta_alerts', 'meta_audit', 'meta_builds', 'meta_changes', 'meta_locks', 'mkt_bill_links', 'mkt_budgets', 'mkt_campaigns', 'mkt_reallocations', 'mkt_spend', 'mkt_spend_slots'].map(name => [name, { none: 'Advertising figures and settings.' }])),
  ...Object.fromEntries(['hr_appraisals', 'hr_assets', 'hr_attendance', 'hr_audit', 'hr_candidates', 'hr_celebrations', 'hr_daily', 'hr_employees', 'hr_exits', 'hr_kpi_actuals', 'hr_kpis', 'hr_letters', 'hr_notices', 'hr_notices/acks', 'hr_payroll_runs', 'hr_payslips', 'hr_presence', 'hr_private', 'hr_requests'].map(name => [name, { none: 'Staff and job candidates.' }])),
  ...Object.fromEntries(['hr', 'hr/letters', 'hr/payslips', 'hr/documents', 'partners', 'questionnaire', 'report_files', 'custom', 'settings', 'functions'].map(name => [name, { none: 'Not a collection: a file folder, a page or an error code.' }])),
}

// ---------------------------------------------------------------- every collection the code or the rules name
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? (/^(node_modules|__tests__)$/.test(entry.name) ? [] : sources(`${dir}/${entry.name}`))
    : /\.tsx?$/.test(entry.name) && !/test/i.test(entry.name) ? [`${dir}/${entry.name}`] : [])
}
// A call whose collection name is not written out. Listed by file and expression: the names it can stand for, or the
// function that hands it on, whose calls are then read instead. Anything not listed fails, so a new collection cannot hide behind a variable.
const LEAD_CHILDREN = ['crm_visits', 'crm_tasks', 'crm_deals', 'lead_activities']
const ERASED_IN = ['crm_leads', 'crm_customers', 'crm_deals', 'crm_visits', 'crm_tasks', 'lead_activities', 'notifications', 'crm_calls', 'wa_messages', 'wa_outbox', 'mail_outbox', 'gre_checkins', 'partner_registrations', 'meta_leads', 'questionnaire_responses', 'crm_bookings', 'wa_bot_sessions', 'privacy_consents']
const KEPT = ['crm_design_changes', 'crm_service_requests', 'crm_payments', 'crm_receipts', 'crm_demands', 'crm_refunds', 'crm_documents', 'crm_commissions', 'workflow_runs', 'work_reports', 'shared_documents', 'crm_units', 'wa_stats', 'wa_optouts']
const LEGAL_ITEMS = ['legal_docs', 'legal_cases', 'legal_obligations']
const SITE_ITEMS = ['con_schedules', 'con_old_plans', 'con_reports', 'con_drawings', 'con_inspections', 'con_snags']
const VARIABLE: Record<string, { names?: string[]; by?: string[] }> = {
  '/functions/src/construction/site.ts collection': { by: ['of'] },
  '/functions/src/construction/site.ts ${collection}': { names: ['con_drawings', 'con_reports', 'con_snags'] },
  '/functions/src/construction/store.ts ${path}': { names: SITE_ITEMS },
  '/functions/src/procurement/requisitions.ts COLLECTIONS[kind as keyof typeof COLLECTIONS]': { names: ['proc_items', 'requisitions', 'rfqs', 'purchase_orders', 'grns', 'stock_levels', 'stock_moves'] },
  '/functions/src/legal/documents.ts ${collection}': { names: [...LEGAL_ITEMS, 'crm_customers', 'crm_deals', 'crm_units', 'crm_partners'] },
  '/functions/src/legal/documents.ts ${path}': { names: LEGAL_ITEMS },
  '/functions/src/legal/registers.ts collection': { names: LEGAL_ITEMS },
  '/functions/src/legal/registers.ts ${collection}': { names: LEGAL_ITEMS },
  '/functions/src/legal/reminders.ts ${collection}': { names: LEGAL_ITEMS },
  '/functions/src/legal/reminders.ts collection': { names: LEGAL_ITEMS },
  '/functions/src/calendarSync.ts COLLECTIONS.tasks': { names: ['crm_tasks'] },
  '/functions/src/calendarSync.ts COLLECTIONS.visits': { names: ['crm_visits'] },
  '/functions/src/calendarSync.ts ${COLLECTIONS[name]}': { names: ['crm_tasks', 'crm_visits'] },
  '/functions/src/command/search.ts kind.collection': { names: ['crm_leads', 'crm_deals', 'crm_tasks', 'crm_customers', 'crm_units', 'crm_partners'] },
  '/functions/src/command/summary.ts name': { by: ['crmRows'] },
  '/functions/src/crm/teamScopeLib.ts name': { names: ['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks'] },
  '/functions/src/execRestamp.ts collection': { names: ['crm_payments', 'crm_receipts', 'crm_demands', 'crm_documents', 'crm_design_changes'] },
  '/functions/src/finance/bankImport.ts source.collection': { names: ['crm_receipts', 'crm_vendor_payments', 'crm_refunds', 'crm_commission_payouts'] },
  '/functions/src/finance/financeExport.ts collection': { by: ['entityDocs'] },
  '/functions/src/finance/financeExport.ts ${collection}': { by: ['namesOf'] },
  '/functions/src/hr/offboard.ts name': { names: ['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks'] },
  '/functions/src/mergeLeads.ts collection': { names: LEAD_CHILDREN },
  '/functions/src/numbering.ts COUNTERS': { names: ['number_counters'] },
  '/functions/src/partners/portal.ts name': { by: ['rowsWhere'] },
  '/functions/src/partners/records.ts name': { by: ['of'], names: ['partner_logins', 'agency_contracts', 'agency_targets', 'agency_claims'] },
  '/functions/src/crmApprovals.ts ${SUBJECT_COLLECTION[builtIn]}': { names: ['crm_deals', 'crm_units', 'meta_changes', 'crm_receipts', 'crm_vendor_payments', 'crm_refunds', 'crm_commission_payouts', 'crm_bills', 'mkt_reallocations', 'attribution_log', 'crm_partners', 'privacy_requests', 'crm_tasks', 'workflow_runs'] },
  '/functions/src/crmApprovals.ts ${handlerOf(type).collection}': { names: ['crm_deals', 'crm_units', 'meta_changes', 'crm_receipts', 'crm_vendor_payments', 'crm_refunds', 'crm_commission_payouts', 'crm_bills', 'mkt_reallocations', 'attribution_log', 'crm_partners', 'privacy_requests', 'crm_tasks', 'workflow_runs'] },
  '/functions/src/crmApprovals.ts ${collection}': { by: ['financeOutcome'] },
  '/functions/src/crmDocuments.ts ${collection}': { by: ['refOf'] },
  '/functions/src/privacy/erase.ts name': { names: ['crm_deals', 'crm_bookings'] },
  '/functions/src/privacy/erase.ts ${entry.c}': { names: ERASED_IN },
  '/functions/src/privacy/kept.ts name': { by: ['under', 'pass'], names: [...KEPT, ...LEGAL_ITEMS] },
  '/functions/src/privacy/kept.ts c': { names: ['notifications', 'mail_outbox'] },
  '/functions/src/privacy/store.ts name': { by: ['scan', 'linked'], names: ERASED_IN },
  "/functions/src/waTriggers.ts ${email ? 'mail_outbox' : 'wa_outbox'}": { names: ['mail_outbox', 'wa_outbox'] },
  '/src/crm/booking/documentsClient.ts collectionName': { by: ['useBookingRows'] },
  '/src/crm/receivablesClient.ts name': { by: ['useCollection'] },
  '/src/data/crmCollections.ts COLLECTION_OF[subscription.id]': { names: ['crm_leads', 'crm_deals', 'crm_visits', 'crm_tasks', 'crm_payments', 'crm_units'] },
  '/src/hr/store.ts path': { by: ['useCollection'] },
  '/src/pages/MetaAds.tsx name': { by: ['readAll'], names: ['crm_leads', 'crm_visits', 'crm_deals'] },
  '/src/pages/MetaAlerts.tsx name': { by: ['useFeed'] },
  '/src/portal/portalClient.ts name': { by: ['rowsOf'] },
}
// Calls of those functions that pass a listed variable on.
const HANDED_ON = ['/functions/src/privacy/person.ts scan(collection)', '/functions/src/partners/records.ts of(name)', '/functions/src/privacy/store.ts scan(c)', '/functions/src/privacy/store.ts scan(collection)', '/functions/src/privacy/store.ts scan(name)', '/functions/src/privacy/store.ts linked(c)', '/functions/src/privacy/kept.ts pass(name)', '/src/pages/MetaAds.tsx readAll(name)']
// Words in the listed files that look like a collection and are not one.
const NOT_COLLECTIONS = ['lead_id', 'lead_status', 'lead_settings', 'crm_settings']
// The arguments of a call, from just after its bracket.
function argsOf(text: string, from: number): string[] {
  const out = ['']
  let depth = 0
  let quote = ''
  for (let at = from; at < text.length; at += 1) {
    const char = text[at]
    if (quote) { if (char === '\\') { out[out.length - 1] += char + text[at += 1]; continue } if (char === quote) quote = '' }
    else if ('\'"`'.includes(char)) quote = char
    else if ('([{'.includes(char)) depth += 1
    else if (')]}'.includes(char)) { if (!depth) break; depth -= 1 }
    else if (char === ',' && !depth) { out.push(''); continue }
    out[out.length - 1] += char
  }
  return out.map(part => part.trim())
}
const plainName = (argument = '') => argument.match(/^['"`]([a-z][a-z0-9_]*)(?=['"`/])/)?.[1]
const code$ = (text: string) => text.replace(/(^|\s)\/\/[^\n]*/g, '$1')
/** Every collection or collectionGroup call, and every path that starts with a variable, whose name cannot be read off the call. */
function variableNames(files: [string, string][]): { at: string; file: string }[] {
  const out: { at: string; file: string }[] = []
  for (const [file, raw] of files) {
    const text = code$(raw)
    for (const match of text.matchAll(/(\.)?\b(collection|collectionGroup|doc)(?:<[^>(]*>)?\(/g)) {
      const parts = argsOf(text, match.index! + match[0].length)
      const name = match[1] ? parts[0] : parts[1]
      if (!name || plainName(name)) continue
      const path = name.match(/^`(\$\{(?:[^{}]|\{[^{}]*\})*\})/)?.[1]
      if (match[2] === 'doc' && !path) continue
      out.push({ at: `${file} ${path ?? name}`, file })
    }
  }
  return out
}
/** The names handed to a function that passes them on. A name that is itself a variable there comes back as not read. */
function handedTo(by: string, files: [string, string][]): { names: Map<string, string>; unread: string[] } {
  const names = new Map<string, string>()
  const unread: string[] = []
  for (const [file, raw] of files) {
    const text = code$(raw)
    for (const match of text.matchAll(new RegExp(`(?<![\\w.]|function )${by}(?:<(?:[^<>()]|<[^<>]*>)*>)?\\(`, 'g'))) {
      const parts = argsOf(text, match.index! + match[0].length)
      const name = parts[0] === 'db' || parts[0] === 'tx' ? parts[1] : parts[0]
      if (plainName(name)) names.set(plainName(name)!, file)
      else if (!/^\w+: /.test(name ?? '')) unread.push(`${file} ${by}(${name})`)
    }
  }
  return { names, unread }
}
const FILES: [string, string][] = [...sources(`${ROOT}/functions/src`), ...sources(`${ROOT}/src`)].map(file => [`/${file.slice(ROOT.length).replace(/^[\/]+/, '')}`, readFileSync(file, 'utf8')])
// An exported function is called from anywhere, any other only in its own file.
const callers = (at: string, by: string) => {
  const own = FILES.filter(([file]) => at.startsWith(`${file} `))
  return own.some(([, text]) => new RegExp(`export (?:async )?(?:function|const) ${by}\\b`).test(text)) ? FILES : own
}
function named(): Map<string, string> {
  const found = new Map<string, string>()
  const note = (name: string, where: string) => { if (!found.has(name)) found.set(name, where) }
  const stack: { depth: number; path: string }[] = []
  let depth = 0
  for (const part of readFileSync(`${ROOT}/firestore.rules`, 'utf8').replace(/\/\/.*/g, '').matchAll(/match (\/\S+) \{|\{|\}/g)) {
    if (part[1]) {
      stack.push({ depth, path: part[1] })
      const names = stack.slice(1).map(row => row.path).join('').split('/').slice(1).filter((name, index) => index % 2 === 0 && !name.startsWith('{'))
      if (names.length) note(names.join('/'), 'firestore.rules')
      depth += 1
    } else if (part[0] === '{') depth += 1
    else { depth -= 1; if (stack.length && stack[stack.length - 1].depth === depth) stack.pop() }
  }
  const within = "[a-z][a-z0-9_]*"
  const groups = new Map<string, string>()
  for (const file of [...sources(`${ROOT}/functions/src`), ...sources(`${ROOT}/src`)]) {
    const text = readFileSync(file, 'utf8')
    for (const pattern of [`(?:collection|doc)\\(\\s*(?:\\w+(?:\\.\\w+)*,\\s*)?['"\`](${within})['"\`/]`, `['"\`](${within})/\\$\\{`]) {
      for (const match of text.matchAll(new RegExp(pattern, 'g'))) if (text.slice(match.index! - 60, match.index!).match(/`crm_\w+\/\$\{[^`]*$/) === null && !(match[1] === 'log')) note(match[1], file.slice(ROOT.length))
    }
    for (const match of text.matchAll(new RegExp(`['"\`](${within})/\\$\\{[^\`]*?\\}/(${within})`, 'g'))) note(`${match[1]}/${match[2]}`, file.slice(ROOT.length))
    for (const match of text.matchAll(new RegExp(`collectionGroup\\(\\s*(?:\\w+(?:\\.\\w+)*,\\s*)?['"\`](${within})['"\`]`, 'g'))) groups.set(match[1], file.slice(ROOT.length))
    for (const match of text.matchAll(new RegExp(`collection\\(\\w+, '(${within})', \\w+, '(${within})'`, 'g'))) note(`${match[1]}/${match[2]}`, file.slice(ROOT.length))
  }
  // A name under any parent (a collection group) is known once a parent is. One nobody has placed is still reported.
  const known = (name: string, where: string) => { if (![...found.keys()].some(path => path.endsWith(`/${name}`))) note(name, where) }
  for (const [name, where] of groups) known(name, where)
  // A list the variable runs over can grow: whatever is quoted like a collection in such a file counts as one.
  for (const [file, text] of FILES) if (Object.keys(VARIABLE).some(at => at.startsWith(`${file} `))) {
    for (const [, name] of text.matchAll(/'((?:crm|hr|wa|mail|lead|meta|mkt|partner|agency|privacy|user|task|work|workflow|shared|unit|attribution|gre|questionnaire|con|legal|purchase|vendor|stock)_[a-z_]+)'/g)) if (!NOT_COLLECTIONS.includes(name)) note(name, file)
  }
  for (const [at, { names = [], by = [] }] of Object.entries(VARIABLE)) {
    for (const name of names) note(name, 'VARIABLE')
    for (const one of by) for (const [name, where] of handedTo(one, callers(at, one)).names) known(name, where)
  }
  return found
}
describe('collections a customer could be written into', () => {
  it('are all decided about: seeded below, or said to hold no customer', () => {
    const found = named()
    expect(found.size).toBeGreaterThan(100)
    expect([...found].filter(([name]) => !(name in PLACES)).map(([name, where]) => `${name} (${where}): add it to PLACES in everyPlace.emulator.test.ts`)).toEqual([])
  })
  it('every call that gets its collection from a variable is listed with the names it can have', () => {
    const calls = [...new Set(variableNames(FILES).map(call => call.at))]
    expect(calls.filter(at => !VARIABLE[at])).toEqual([])
    // A line for a call that is gone would let a later one through unread.
    expect(Object.keys(VARIABLE).filter(at => !calls.includes(at))).toEqual([])
    const unread = Object.entries(VARIABLE).flatMap(([at, { by = [] }]) => by.flatMap(one => handedTo(one, callers(at, one)).unread))
    expect([...new Set(unread)].filter(call => !HANDED_ON.includes(call))).toEqual([])
  })
  it('sees a name behind a variable, a wrapper and a template', () => {
    const file = (text: string): [string, string][] => [['/x.ts', text]]
    for (const text of ['db.collection(name).get()', 'db.collectionGroup(kind).get()', 'query(collection(db, NAMES[0]))', 'db.collection<Row>(name)', 'db.doc(`${name}/${id}`)', 'db.collection(`${prefix}_new`)', 'tx.get(db.collection(\n  name,\n))']) {
      expect(variableNames(file(text)), text).toHaveLength(1)
    }
    for (const text of ["db.collection('crm_leads')", "collection(db, 'crm_leads', id, 'x')", '// db.collection(name)', 'db.doc(`crm_leads/${id}`)']) expect(variableNames(file(text)), text).toEqual([])
    expect([...handedTo('under', file("under('history', 'changes'); under(other, 'x')")).names.keys()]).toEqual(['history'])
    expect(handedTo('under', file('under(other, 1)')).unread).toEqual(['/x.ts under(other)'])
  })
})

// ---------------------------------------------------------------- the database, with its triggers
const live = !!process.env.FIRESTORE_EMULATOR_HOST
const blocked = new Set<string>()
if (live) {
  // Nothing leaves this machine, whatever a trigger tries to send.
  const connect = net.Socket.prototype.connect
  net.Socket.prototype.connect = function (this: net.Socket, ...args: any[]) {
    const options = Array.isArray(args[0]) ? args[0][0] : args[0]
    const host = typeof options === 'object' ? options.host ?? 'localhost' : args[1]
    if (typeof options === 'object' && options.path || ['localhost', '127.0.0.1', '::1'].includes(String(host))) return (connect as any).apply(this, args)
    blocked.add(String(host))
    process.nextTick(() => this.destroy(new Error(`network is off in this test: ${host}`)))
    return this
  } as never
  Object.assign(process.env, { STORAGE_BUCKET: 'demo-none', METADATA_SERVER_DETECTION: 'none', FIREBASE_STORAGE_EMULATOR_HOST: '127.0.0.1:1' })
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS
}
const all: Row = live ? await import('../src/index') : {}
const db = live ? (await import('firebase-admin/firestore')).getFirestore() : (null as never)

type Snap = FirebaseFirestore.DocumentSnapshot
type Event = { path: string; before: Snap; after: Snap; time: string }
let queue: Event[] = []
let known = new Map<string, string>()
const print = (snap: Snap) => (snap.exists ? JSON.stringify(snap.data()) : '')
const triggers = Object.entries(all).flatMap(([name, fn]) => {
  const event = fn?.__endpoint?.eventTrigger
  if (!String(event?.eventType ?? '').startsWith('google.cloud.firestore.')) return []
  const pattern = String(event.eventFilterPathPatterns?.document ?? event.eventFilters?.document)
  const keys = [...pattern.matchAll(/\{(\w+)\}/g)].map(match => match[1])
  return [{ name, kind: String(event.eventType).match(/\.(created|updated|deleted|written)/)![1], keys, path: new RegExp(`^${pattern.replace(/\{\w+\}/g, '([^/]+)')}$`), run: fn.run as (event: unknown) => Promise<unknown> }]
})

// Every write of every kind goes through one commit; what it changed becomes an event.
function watchWrites() {
  const proto = Object.getPrototypeOf(db.batch())
  const commit = proto._commit
  proto._commit = async function (this: any, options: unknown) {
    const paths = [...new Set((this._ops as { docPath: string }[]).map(op => op.docPath))]
    const read = () => Promise.all(paths.map(path => db.doc(path).get()))
    const before = await read()
    const out = await commit.call(this, options)
    const time = new Date().toISOString()
    const after = await read()
    paths.forEach((path, index) => {
      known.set(path, print(after[index]))
      if (print(before[index]) !== print(after[index])) queue.push({ path, before: before[index], after: after[index], time })
    })
    return out
  }
}
const failures = new Set<string>()
async function settle() {
  let ran = 0
  while (queue.length) {
    const event = queue.shift()!
    if (++ran > 5000) throw new Error('the triggers never come to rest')
    for (const trigger of triggers) {
      const match = event.path.match(trigger.path)
      if (!match || (trigger.kind === 'created' && (event.before.exists || !event.after.exists)) || (trigger.kind === 'updated' && !(event.before.exists && event.after.exists)) || (trigger.kind === 'deleted' && event.after.exists)) continue
      const data = trigger.kind === 'created' ? event.after : trigger.kind === 'deleted' ? event.before : { before: event.before, after: event.after }
      await trigger.run({ id: `e${ran}-${event.time}`, time: event.time, document: event.path, params: Object.fromEntries(trigger.keys.map((key, index) => [key, match[index + 1]])), data, authType: 'system' })
        .catch(error => { failures.add(`${trigger.name}: ${String(error?.message).slice(0, 300)}`) })
    }
  }
}
// The whole database, whatever is in it.
async function everything(): Promise<Map<string, Row>> {
  const out = new Map<string, Row>()
  const walk = async (collections: FirebaseFirestore.CollectionReference[]): Promise<void> => {
    for (const collection of collections) await Promise.all((await collection.listDocuments()).map(async ref => {
      const [snap, below] = await Promise.all([ref.get(), ref.listCollections()])
      if (snap.exists) out.set(ref.path, snap.data()!)
      await walk(below)
    }))
  }
  await walk(await db.listCollections())
  for (const [path, row] of out) if (known.get(path) !== JSON.stringify(row)) throw new Error(`a write to ${path} was not seen, so its triggers did not run`)
  return out
}
// In every form it is stored in: +91, 91, spaces, dashes, a number; in a value, a key or the id.
const holds = (path: string, row: Row): string[] => {
  const words = `${path} ${JSON.stringify(row)}`.toLowerCase()
  return [...(words.replace(/(?<=\d)[\s\-().]+(?=\d)/g, '').includes(PHONE) ? ['phone'] : []), ...(words.includes(EMAIL) || words.includes(encodeURIComponent(EMAIL)) ? ['email'] : []), ...([FIRST, LAST].some(word => words.replace(EMAIL, '').includes(word.toLowerCase())) ? ['name'] : [])]
}
const nameOf = (path: string) => path.split('/').filter((_, index) => index % 2 === 0).join('/')

type Asked = { id: string; kept: string[] }
const call = (name: string, email: string, data: unknown) => all[name].run({ auth: { uid: email, token: { email, email_verified: true } }, data })
async function approve(id: string, approvalId: string): Promise<Asked> {
  const shown = await call('privacyRequestGet', SECOND, { id })
  await call('crmApprovalDecide', SECOND, { id: approvalId, decision: 'approve', note: 'ok', listSeen: shown.version })
  await settle()
  return { id, kept: shown.kept }
}
async function ask(): Promise<Asked> {
  const { id, approvalId } = await call('privacyEraseRequest', ADMIN, { phone: PHONE, email: EMAIL, reason: 'asked by the person' })
  await settle()
  return approve(id, approvalId)
}
const run = async ({ id }: Asked) => { const out = await call('privacyEraseRun', ADMIN, { id }); await settle(); return out }

// Every place that still shows the person and is neither listed as kept nor below a record that is.
async function left({ kept }: Asked): Promise<string[]> {
  const found = new Map<string, string[]>()
  for (const [path, row] of await everything()) {
    const what = holds(path, row)
    if (!what.length || kept.includes(path) || kept.includes(path.split('/').slice(0, 2).join('/'))) continue
    const place = nameOf(path), how = PLACES[place]
    const line = `${place}${how && 'by' in how ? ` [${how.by}]` : ''}`
    found.set(line, [...found.get(line) ?? [], `${path.split('/').slice(1).join('/')} ${what.join('+')}`])
  }
  return [...found].sort().map(([place, rows]) => [place, rows.sort()] as const).map(([place, rows]) => `${place}: ${rows.length > 4 ? `${rows.length} records, such as ${rows.slice(0, 2).join('; ')}` : rows.join('; ')}`)
}

describe.skipIf(!live)('after an erase nothing of the person is left, except what the admin was told is kept', () => {
  beforeAll(() => {
    if (!process.env.GCLOUD_PROJECT?.startsWith('demo-')) throw new Error('demo project only')
    expect(triggers.length).toBeGreaterThan(25)
    watchWrites()
  })
  afterEach(() => {
    vi.restoreAllMocks()
    if (failures.size || blocked.size) console.log('failed here:', [...failures], 'kept off the network:', [...blocked])
  })
  beforeEach(async () => {
    await fetch(`http://${process.env.FIRESTORE_EMULATOR_HOST}/emulator/v1/projects/${process.env.GCLOUD_PROJECT}/databases/(default)/documents`, { method: 'DELETE' })
    queue = []; known = new Map(); failures.clear()
    for (const [email, role] of [[ADMIN, 'admin'], [SECOND, 'admin'], [EXEC, 'executive']]) await db.doc(`allowlist/${email}`).set({ role })
    for (const [name, place] of Object.entries(PLACES)) if ('rows' in place) for (const [id, row] of Object.entries(place.rows)) {
      const [parent, child] = name.split('/'), [first, second] = id.split('/')
      await db.doc(child ? `${parent}/${first}/${child}/${second}` : `${name}/${id}`).set(row)
    }
    await settle()
    // Ordinary work before anyone asks: the history triggers record it.
    await db.doc('crm_tasks/t1').update({ title: `Call ${NAME} again`, notes: `${called} after six`, updatedBy: EXEC })
    await db.doc('crm_leads/l1').update({ city: 'Goa', remarks: `${called} after six`, updatedBy: EXEC })
    await db.doc('crm_visits/v1').update({ notes: `${NAME} is late`, updatedBy: EXEC })
    await settle()
  }, 120_000)

  it('control: every place seeded does hold the person before', async () => {
    const holding = new Set([...await everything()].filter(([path, row]) => holds(path, row).length).map(([path]) => nameOf(path)))
    expect(Object.entries(PLACES).filter(([name, place]) => 'rows' in place && !holding.has(name)).map(([name]) => name)).toEqual([])
    // And whatever the triggers wrote themselves has been decided about too.
    expect([...holding].filter(name => !(PLACES[name] && 'rows' in PLACES[name]))).toEqual([])
  })

  it('from the request to done', async () => {
    const asked = await ask()
    expect((await run(asked)).status).toBe('done')
    expect(await left(asked)).toEqual([])
  }, 120_000)

  // Whatever is still missing from the kept list, the erase and its triggers must never add a copy.
  it('the erase itself writes the person down nowhere new', async () => {
    const asked = await ask()
    const before = new Set((await everything()).keys())
    expect((await run(asked)).status).toBe('done')
    expect([...await everything()].filter(([path, row]) => !before.has(path) && holds(path, row).length).map(([path, row]) => `${path} ${holds(path, row).join('+')} ${JSON.stringify(row).slice(0, 200)}`)).toEqual([])
  }, 120_000)

  it('when it stops halfway and is run again', async () => {
    for (let index = 0; index < 150; index += 1) await db.doc(`lead_activities/more${index}`).set({ lead_id: 'l1', at, kind: 'note', body: called, meta: {} })
    await settle()
    const asked = await ask()
    const original = db.runTransaction.bind(db)
    let turn = 0
    vi.spyOn(db, 'runTransaction').mockImplementation(((work: never, options: never) => (++turn === 2 ? Promise.reject(new Error('the server stopped')) : original(work, options))) as never)
    await expect(run(asked)).rejects.toThrow('the server stopped')
    vi.restoreAllMocks()
    await settle()
    // Half is gone, half is not, and the triggers have run on the first half.
    const half = [...await everything()].filter(([path, row]) => path.startsWith('lead_activities/more') && holds(path, row).length).length
    expect(half).toBeGreaterThan(0)
    expect(half).toBeLessThan(150)
    expect((await run(asked)).status).toBe('done')
    expect(await left(asked)).toEqual([])
  }, 120_000)

  it('when a booking stops it, and it is asked and approved again', async () => {
    const asked = await ask()
    const original = db.runTransaction.bind(db)
    let turn = 0
    vi.spyOn(db, 'runTransaction').mockImplementation((async (work: never, options: never) => {
      if (++turn === 1) await db.doc('crm_bookings/B-new').set({ dealId: 'd1', customerId: 'c2', status: 'provisional', archived: false })
      return original(work, options)
    }) as never)
    expect((await run(asked)).status).toBe('stopped')
    vi.restoreAllMocks()
    await db.doc('crm_bookings/B-new').update({ status: 'cancelled' })
    await settle()
    const out = await run(asked)
    expect(out.status).toBe('pending')
    const again = await approve(out.id, out.approvalId)
    expect((await run(again)).status).toBe('done')
    expect(await left(again)).toEqual([])
  }, 120_000)

  it('after staff go on working with the erased records', async () => {
    const asked = await ask()
    await run(asked)
    const by = { updatedBy: EXEC }
    for (const [path, patch] of [
      ['crm_tasks/t1', { status: 'Done', start: '2026-02-01T06:00:00.000Z', ...by }], ['crm_tasks/t1', { execEmail: ADMIN, exec: 'Adm', notes: 'Closed', ...by }], ['crm_tasks/t1', { archived: true, ...by }],
      ['crm_leads/l1', { status: 'lost', ...by }], ['crm_leads/l1', { exec: 'Adm', execEmail: ADMIN, city: 'Delhi', ...by }], ['crm_leads/l1', { archived: true, ...by }],
      ['crm_visits/v1', { status: 'Completed', ...by }], ['crm_deals/d1', { stage: 'Lost', value: 200, execEmail: ADMIN, ...by }], ['crm_units/u2', { status: 'Blocked', ...by }],
    ] as [string, Row][]) { await db.doc(path).update(patch); await settle() }
    expect(await left(asked)).toEqual([])
  }, 120_000)

  // A job that copies from a record the erase left alone would write the person down again, after the admin was told it is done.
  it('when every scheduled job has run once more', async () => {
    const asked = await ask()
    await run(asked)
    const before = new Set((await everything()).keys())
    for (const [name, fn] of Object.entries(all)) if (fn?.__endpoint?.scheduleTrigger) {
      await Promise.race([fn.run({ scheduleTime: new Date().toISOString() }), new Promise((_, stop) => setTimeout(() => stop(new Error('took over 20 seconds')), 20_000))])
        .catch(error => { failures.add(`${name}: ${String(error?.message).slice(0, 300)}`) })
      await settle()
    }
    expect([...await everything()].filter(([path, row]) => !before.has(path) && !asked.kept.includes(path) && holds(path, row).length).map(([path, row]) => `${path} ${holds(path, row).join('+')} ${JSON.stringify(row).slice(0, 200)}`)).toEqual([])
  }, 300_000)

  // A trigger can run well after its write.
  it('when the triggers of an edit made just before it run only after it', async () => {
    const asked = await ask()
    const late: Event[] = []
    for (const [path, patch] of [['crm_tasks/t1', { notes: `${called} at noon` }], ['crm_leads/l1', { remarks: `${called} at noon` }], ['crm_visits/v1', { notes: `${called} at noon` }]] as [string, Row][]) {
      const before = await db.doc(path).get()
      await db.doc(path).update(patch); await db.doc(path).update(before.data()!)
    }
    late.push(...queue.splice(0))
    expect((await run(asked)).status).toBe('done')
    queue.push(...late)
    await settle()
    expect(await left(asked)).toEqual([])
  }, 120_000)
})
