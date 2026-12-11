import { members, PROJ_INFO } from '../data'
import { inrShort, mulberry, TODAY_ISO } from '../data/util'
import type { ActivityKind } from '../auth/leadActivities'

type Row = Record<string, any>
type Author = 'exec' | 'manager' | 'accounts'
type Phase = { author: Author; kind: ActivityKind; gap: [number, number]; lines: string[] }
type Rand = () => number

export type SeedEntry = { at: string; kind: ActivityKind; authorName: string; authorEmail: string; body: string }

const MANAGER_NAME = 'Aditya Rane'
const ACCOUNTS_NAME = 'Meghna Salvi'
const MAX_SEED_NOTES = 6

const phase = (author: Author, kind: ActivityKind, gap: [number, number], lines: string[]): Phase => ({ author, kind, gap, lines })

const LEAD_PHASES = {
  freshPick: phase('exec', 'note', [3, 90], [
    "Picked up {first}'s enquiry from {source}. {config} at {project}, budget around {budget}. Will call shortly.",
    'New lead from {source}: {config} in {loc}, {budget} budget. Going through the details before calling.',
    '{first} enquired on {source} for {project}. Checked the profile, looks like a genuine {config} requirement.',
    'Enquiry from {source} assigned to me. Looking at {config}, budget {budget}, based in {city}. Calling now.',
    "Reviewed {name}'s enquiry ({source}). Interested in {project}, {config}. Will try connecting today.",
    "Got {first}'s details via {source}. Budget about {budget} for {config}, will reach out with project info.",
  ]),
  freshCall: phase('exec', 'call', [30, 240], [
    'Tried {first} on call, rang a few times but no pickup. Will retry after lunch.',
    '{first} is in a meeting right now, will try again this evening.',
    'Called {first}, phone went to voicemail. Sent a WhatsApp intro with {project} details.',
    'Spoke briefly with {first}, line was bad. Will call back in an hour to discuss {config}.',
    'Dialled twice, no answer yet. Dropped a WhatsApp about {project}, will follow up tomorrow morning.',
    'First attempt made, {first} did not pick up. Will try again in the evening slot.',
  ]),
  rnr: phase('exec', 'call', [600, 1800], [
    'Called {first} {times}, RNR. Will try a different time slot tomorrow.',
    'No answer again from {first}. Sent a WhatsApp, will try once more this evening.',
    'RNR again, phone rang out. Trying tomorrow morning before 10.',
    '{first} not picking up since morning. Marked RNR, will keep trying for a couple of days.',
    'Still no response from {first}. WhatsApp shows delivered but not read.',
    'Tried both numbers, nobody answered. Following up again tomorrow.',
    'Another attempt, phone switched off. Will retry after 6 PM.',
  ]),
  callback: phase('exec', 'call', [60, 1440], [
    'Spoke to {first}, busy right now. Asked me to call back {when}.',
    '{first} picked up but is travelling, wants a call {when}. Noted.',
    'Client is in office, asked me to ring {when}. Will do.',
    'Quick call with {first}, interested but cannot talk now. Callback {when}.',
    '{first} said to call back {when} once the family is around.',
    'Connected with {first} for two minutes, asked to revert {when}. Reminder set.',
  ]),
  interested: phase('exec', 'note', [60, 1440], [
    'Good call with {first}. Looking for {config} in {loc} area, budget {budget}, possession in 6-8 months is fine. Sent the brochure on WhatsApp.',
    '{first} is interested in {project}, {config}. Budget is {budget}, wants a {facing}-facing unit. Shared brochure and price sheet.',
    'Spoke to {first} at length. Requirement: {config} for self use, budget {budget}, loan with {loan} likely. Brochure sent.',
    'Requirement captured: {config}, {budget}, {city}. {first} liked the {project} location. Sent brochure and floor plans.',
    '{first} is serious, currently renting in {city} and wants to shift within a year. Shared project details on WhatsApp.',
    'Discussed {project} with {first}. Needs {config}, budget flexible up to {budget}. Brochure and walkthrough video sent.',
  ]),
  brochure: phase('exec', 'note', [300, 2880], [
    'Followed up on the brochure, {first} has gone through it and likes the layout. Will discuss with family.',
    '{first} asked about payment plan and possession date, shared the details.',
    'Called to check on the brochure. {first} wants to compare with one more project before deciding.',
    'Shared cost sheet for {config}. {first} says it is a bit stretched, will think over.',
    'Client confirmed brochure received. Asked about nearby schools and connectivity, replied on WhatsApp.',
    'Follow-up done, {first} is positive. Will push for a site visit this weekend.',
  ]),
  gmeet: phase('exec', 'note', [180, 2880], [
    'Fixed a Google Meet with {first} for {meet}. {first} is outside {city} so cannot visit right away.',
    '{first} prefers an online walkthrough first. Gmeet scheduled {meet}, link shared on WhatsApp.',
    'Gmeet booked for {meet} to walk {first} through {project} and the {config} layouts.',
    'Scheduled a video call on {meet}. {first} will join along with {family}.',
    'Client is based out of town, so Gmeet fixed for {meet}. Will share the project presentation.',
    'Gmeet lined up for {meet}, sent invite and project deck.',
  ]),
  gmeetDone: phase('exec', 'meeting', [1440, 4320], [
    'Gmeet done. Walked {first} through {project}, {config} layouts and pricing. Positive response, will plan a site visit.',
    'Completed the video call with {first}. Questions were on payment plan and possession. Pushing for a visit.',
    'Gmeet went well, {first} liked the amenities and the {config} plan. Next step is a site visit.',
    'Presented {project} on Gmeet. {first} and {family} attended, asked about RERA and loan tie-ups.',
    'Online meeting over. {first} wants to see the sample flat, will fix a visit soon.',
    'Gmeet done, shared the cost sheet after the call. {first} to revert after discussing at home.',
  ]),
  sv: phase('exec', 'note', [120, 2880], [
    'Site visit fixed for {visit}. {first} is coming with {family}. Will confirm a day before.',
    '{first} confirmed a visit to {project} on {visit}. Will take them through the sample flat.',
    'Visit scheduled {visit}, {family} also joining. Sent location pin on WhatsApp.',
    'Booked {first} for a site visit on {visit}. Asked to carry ID proof for entry.',
    'SV fixed for {visit}. {first} wants to see {config} on a higher floor, will line up units.',
    'Visit confirmed for {visit}. Reminder call to be done the previous evening.',
  ]),
  svdnb: phase('exec', 'note', [1440, 5760], [
    'Site visit done. {first} liked the project but {obj}. Will follow up in a couple of days.',
    '{first} visited with {family} and {obj}. Shared revised cost sheet.',
    'Visit completed. {first} {obj}. Told them we can look at alternatives.',
    'Showed sample flat and amenities. {first} is positive but {obj}. Needs time to discuss.',
    'SVDNB. {first} thought the project is good, however {first} {obj}. Will push for a revisit.',
    'Visit over, {first} wants to think it over as {first} {obj}. Following up on Friday.',
  ]),
  obmScheduled: phase('manager', 'note', [600, 4320], [
    "Looked at {first}'s file. OBM set up for {visit}, will discuss pricing and payment plan personally.",
    'Fixed an OBM with {first} on {visit} to close the open points.',
    'Aligned with {exec}. OBM with {first} scheduled {visit}, cost sheet is ready.',
    'OBM scheduled {visit}. Will present the best available {config} options.',
    'Taking over the discussion with {first}, OBM on {visit}.',
    'OBM slot confirmed {visit}, {first} is bringing {family}.',
  ]),
  obmDone: phase('manager', 'note', [1440, 4320], [
    'OBM done with {first}. Discussed the {config} options, pricing and the payment plan. Client is positive.',
    'Met {first} and {family}. Went through the cost sheet, they asked for a better rate. Will revert after approval.',
    'OBM completed. Concern was that {first} {obj}; offered {disc}. Client to confirm.',
    'Had a long meeting with {first}. Ready to move ahead subject to {disc}.',
    'OBM over. {first} is serious about {project}, needs a day to arrange funds.',
    'Discussed final pricing with {first}. Expecting a decision within the week.',
  ]),
  bookingManager: phase('manager', 'note', [600, 4320], [
    'Negotiated with {first}, agreed at {disc}. Booking form to be shared, token {token}.',
    'Final rate discussed for {unit}. {first} wants {disc}, approved from my side.',
    '{first} agreed on the rate. Booking form to go out, waiting on {token} token.',
    'Closed the discussion on {unit}. Gave {disc}. Token expected by tomorrow.',
    'Pricing finalised for {config}. {first} will transfer {token} via {mode}.',
    'Okayed {disc} for {first}. Please collect the booking form and {token} token.',
  ]),
  bookingExec: phase('exec', 'note', [120, 1440], [
    'Booking form sent to {first}. Token of {token} promised by {mode} tomorrow.',
    'Followed up for token. {first} is arranging funds, will pay {token} by evening.',
    'Sent KYC checklist along with the booking form. {first} to return the signed copy.',
    '{first} has the booking form, waiting on a cheque for {token}.',
    'Reminded {first} about the booking form and {token} token, says will do by the weekend.',
    'Booking form filled partially, token {token} pending. Following up tomorrow.',
  ]),
  revisit: phase('exec', 'note', [600, 4320], [
    '{first} wants a second visit with {family}. Revisit fixed for {visit}.',
    'Revisit scheduled {visit}. Will show the higher-floor {config} units.',
    'Fixed revisit on {visit}, {family} will join this time to finalise.',
    '{first} asked for another look at the sample flat. Revisit on {visit}.',
    'Revisit confirmed for {visit}. Will keep the cost sheet ready.',
    'Second visit planned {visit}. {first} is comparing with another project nearby, need to close well.',
  ]),
  rvdnb: phase('exec', 'note', [1440, 5760], [
    'Revisit done. {first} is almost there but {obj}. Will push for a decision this week.',
    '{first} and {family} revisited. Still hesitating as {first} {obj}. Discussed options with manager.',
    'RVDNB. Client liked the unit but {obj}. Will check with management.',
    'Second visit completed. {first} {obj}. Will call again in two days.',
    'Revisit over, no booking yet. {first} {obj}. Keeping in touch.',
    '{first} needs a few more days, since {first} {obj}.',
  ]),
  booked: phase('exec', 'note', [1440, 7200], [
    'Booking done! {first} paid {token} token for {unit}, {project}. Agreement paperwork next.',
    '{first} booked {unit} ({config}) at {project}. Token {token} received via {mode}. Will share the allotment letter.',
    'Closed. {first} confirmed {unit}. Token {token} received, KYC documents collected.',
    'Booking confirmed for {unit}. Token {token} credited. Home loan with {loan} being processed.',
    '{first} has booked {unit}. Token {token} done, sale agreement to be scheduled in 2-3 weeks.',
    'Deal done. {unit} booked by {first}, token {token} by {mode}. Handing over to accounts for the receipt.',
  ]),
  bookedNext: phase('exec', 'note', [60, 1440], [
    'Next steps with {first}: loan sanction from {loan}, agreement draft, and demand letter for the first milestone.',
    'Shared the KYC checklist and payment schedule with {first}. Agreement to follow after loan sanction.',
    'Sent the booking receipt to {first}. Loan documents being collected for {loan}.',
    'Allotment letter shared. Will coordinate with accounts for the next demand letter.',
    'Welcome call done with {first}. Explained construction milestones and the agreement timeline.',
    'Informed {first} about the agreement schedule. Documents are with legal for the draft.',
  ]),
  lostPre: phase('exec', 'note', [1440, 7200], [
    '{first} is no longer looking, bought elsewhere. Closing as lost.',
    'Budget mismatch, {first} needs something well below {budget}. Marking lost.',
    'Client not interested anymore, going ahead with a ready-possession flat. Lost.',
    '{first} said plans are postponed by a year. Marking as lost for now.',
    'No response after multiple attempts over a week. Closing the lead as lost.',
    'Wants a different location than {loc}. Not a fit for our projects, lost.',
  ]),
  lostManager: phase('exec', 'note', [1440, 7200], [
    'Visited and liked it but finalised another project closer to office. Lost.',
    '{first} went with a competitor offering a better rate. Marking lost after final follow-up.',
    'Loan eligibility did not work out for {config}. Client dropped the plan. Lost.',
    'Family decided to postpone buying. Closing as lost, will re-engage after 6 months.',
    '{first} booked a ready project in {city}. Lost to competition.',
    'Could not close on price, client wanted much more discount than approved. Lost.',
  ]),
  junk: phase('exec', 'note', [20, 600], [
    'Wrong number, the person says they never enquired. Marking junk.',
    'Duplicate enquiry, already handled under another lead. Junk.',
    'Number belongs to a broker, not an end customer. Marking junk.',
    'Fake details on the form, phone not reachable. Junk.',
    '{first} is a student doing a survey, not a buyer. Junk.',
    'Enquiry was for rental, not purchase. Marking as junk.',
  ]),
}

const DEAL_PHASES = {
  enquiry: phase('exec', 'note', [3, 90], [
    '{first} reached out about {unit} at {project}. Shared price sheet and floor plan.',
    'Enquiry for {unit}, {project}. {first} wants to know about the payment plan and possession date.',
    'Spoke with {first} regarding {unit}. Quoted {value}, all-inclusive pricing shared on WhatsApp.',
    '{first} is keen on {unit}. Sent availability and cost sheet.',
    'Call with {first}: interested in {unit} at {project}. Will arrange a visit.',
    'Took the enquiry for {unit} from {first}. Checked availability, unit is open at {value}.',
  ]),
  enquiryFollow: phase('exec', 'call', [60, 1440], [
    'Followed up with {first} on {unit}, will confirm the visit date soon.',
    'Called {first} again, wants to see the unit with {family} before deciding.',
    '{first} asked for the payment schedule of {unit}, shared on WhatsApp.',
    'Checked with {first} on the cost sheet. Will come for a visit this week.',
    'Follow-up call done. {first} is comparing {unit} with one more option.',
    '{first} confirmed interest in {unit}, asked for a visit slot.',
  ]),
  visit: phase('exec', 'note', [1440, 7200], [
    'Showed {first} {unit} and the sample flat. Liked the layout and the view.',
    'Site visit done for {unit}. {first} came with {family}, positive feedback.',
    '{first} visited {project} today. Walked through {unit} and the amenities.',
    'Visit completed. {first} wants a lower floor option too, will check availability.',
    'Took {first} and {family} around {project}. They liked {unit}, asked about parking.',
    'Site visit for {unit} went well. Cost sheet handed over.',
  ]),
  negotiation: phase('exec', 'note', [1440, 5760], [
    'Negotiating on {unit}. {first} is asking for {disc}, checking with manager.',
    'Discussed rate for {unit} with {first}. Agreed in principle at {value}, waiting on final approval.',
    '{first} wants a better price on {unit}. Offered {disc}.',
    'Final negotiation round done. Settled at {value} with {disc}.',
    'Client negotiating hard on {unit}. Taking approval from Aditya sir for {disc}.',
    'Price agreed for {unit} at {value}. Loan with {loan} being lined up.',
  ]),
  negotiationManager: phase('manager', 'note', [60, 1440], [
    'Approved {disc} on {unit} for {first}. Please close at {value}.',
    'Spoke to {first} directly. Fine with {disc}, go ahead with the booking form.',
    'Okay with {disc} for {unit}. Do not go below {value}.',
    'Reviewed the negotiation on {unit}. Closing at {value} with {disc} works for us.',
    'Cleared the discount for {first}, {disc}. Get the token this week.',
    'Approved. Offer {disc} and push {first} to pay the token by the weekend.',
  ]),
  token: phase('exec', 'note', [1440, 5760], [
    'Token of {token} received from {first} for {unit}. Booking form signed.',
    '{first} paid token {token} for {unit} via {mode}. Sharing the receipt shortly.',
    'Booking confirmed, {token} token received by {mode}. Moving to agreement paperwork.',
    'Token done for {unit}. {first} has submitted KYC, loan with {loan} in progress.',
    '{token} token paid for {unit}. Sent booking confirmation to the client.',
    'Collected token {token} via {mode} from {first}. Passed details to accounts.',
  ]),
  tokenAccounts: phase('accounts', 'note', [30, 1440], [
    'Token {token} for {unit} received in account, receipt issued.',
    "Booking amount {token} reconciled against {first}'s {mode} payment. Receipt sent.",
    'Token payment of {token} for {unit} credited. Demand letter for the next milestone to follow.',
    'Confirmed {mode} credit of {token} for {unit}. Receipt shared with {first}.',
    'Token {token} cleared. Receipt issued for {unit}.',
    'Token {token} posted to the ledger for {unit}. Pending: KYC copy from client.',
  ]),
  agreement: phase('exec', 'note', [10080, 30000], [
    'Agreement draft for {unit} shared with {first}. Signing planned this month.',
    'Sale agreement discussed with {first}. Legal is reviewing the draft, loan sanction from {loan} received.',
    '{first} signed the agreement for {unit}. Stamp duty payment next.',
    'Agreement for {unit} scheduled, {first} to visit office with documents.',
    'Loan sanction from {loan} in place, agreement paperwork started for {unit}.',
    'Agreement executed for {unit}. Registration date to be fixed.',
  ]),
  agreementAccounts: phase('accounts', 'note', [60, 2880], [
    '10% on agreement received for {unit}. Receipt issued.',
    'Agreement amount credited for {unit} via {mode}. Ledger updated.',
    'Stamp duty and agreement payment for {unit} confirmed. Next demand letter pending.',
    'Received agreement instalment from {first} by {mode}, receipt sent.',
    'Payment on agreement reconciled for {unit}. Balance as per the payment schedule.',
    'Agreement milestone payment for {unit} credited, no dues at this stage.',
  ]),
  registration: phase('exec', 'note', [10080, 40000], [
    'Registration of {unit} fixed at the sub-registrar office. {first} informed about documents.',
    'Registration done for {unit}. Collected copies for our records.',
    '{first} registered {unit}. Handing the file to accounts for closing.',
    'Registration slot booked for {unit}. Reminded {first} to bring originals.',
    'Documents for registration of {unit} verified with legal.',
    'Registration completed. {first} is happy, will schedule a possession walkthrough later.',
  ]),
  registrationAccounts: phase('accounts', 'note', [60, 2880], [
    'Registration charges for {unit} received and receipted.',
    'Stamp duty and registration fee for {unit} paid. Challan copy filed.',
    'Payment against registration for {unit} reconciled. Next due is on possession.',
    'Registration fee by {mode} confirmed for {unit}. Account statement shared with {first}.',
    'Collected pending registration amount for {unit}. Ledger clear till this milestone.',
    'Received registration dues for {unit} from {first}. Receipt issued.',
  ]),
  possession: phase('exec', 'note', [20000, 70000], [
    'Possession of {unit} handed over to {first}. Keys given after final inspection.',
    'Possession walkthrough done for {unit}. Snag list minimal, {first} is happy.',
    '{first} took possession of {unit}. Society formation formalities explained.',
    'Final payment cleared and possession letter issued for {unit}.',
    'Handover of {unit} completed. Collected feedback from {first}, very positive.',
    'Possession done. {first} will move in next month, asked for a referral.',
  ]),
}

type LeadPhaseName = keyof typeof LEAD_PHASES
type DealPhaseName = keyof typeof DEAL_PHASES

const LEAD_PATHS: Record<string, LeadPhaseName[]> = {
  'pre-fresh': ['freshPick', 'freshCall'],
  'pre-rnr': ['freshPick', 'freshCall', 'rnr', 'rnr'],
  'pre-lost': ['freshPick', 'rnr', 'lostPre'],
  'pre-junk': ['freshPick', 'freshCall', 'junk'],
  'pre-callback': ['freshPick', 'freshCall', 'callback'],
  'pre-interested': ['freshPick', 'interested', 'brochure'],
  'pre-gmeet-fixed': ['freshPick', 'interested', 'brochure', 'gmeet'],
  'pre-sv-scheduled': ['freshPick', 'interested', 'brochure', 'sv'],
  'sm-sv-scheduled': ['freshPick', 'interested', 'gmeet', 'gmeetDone', 'sv'],
  'sm-gmeet-scheduled': ['freshPick', 'interested', 'brochure', 'gmeet'],
  'sm-gmeet-done': ['freshPick', 'interested', 'gmeet', 'gmeetDone'],
  'sm-obm-scheduled': ['freshPick', 'interested', 'sv', 'svdnb', 'obmScheduled'],
  'sm-obm-done': ['freshPick', 'interested', 'sv', 'svdnb', 'obmScheduled', 'obmDone'],
  'sm-svdnb': ['freshPick', 'interested', 'sv', 'svdnb'],
  'sm-booking-fo': ['freshPick', 'interested', 'sv', 'svdnb', 'bookingManager', 'bookingExec'],
  'sm-revisit-scheduled': ['freshPick', 'interested', 'sv', 'svdnb', 'revisit'],
  'sm-rvdnb': ['freshPick', 'interested', 'sv', 'svdnb', 'revisit', 'rvdnb'],
  'sm-booked': ['freshPick', 'interested', 'svdnb', 'bookingManager', 'booked', 'bookedNext'],
  'sm-lost': ['freshPick', 'interested', 'sv', 'svdnb', 'lostManager'],
}

const DEAL_PATHS: Record<string, DealPhaseName[]> = {
  Enquiry: ['enquiry', 'enquiryFollow'],
  'Site Visit': ['enquiry', 'enquiryFollow', 'visit'],
  Negotiation: ['enquiry', 'visit', 'negotiation', 'negotiationManager'],
  'Token Paid': ['enquiry', 'visit', 'negotiation', 'negotiationManager', 'token', 'tokenAccounts'],
  Agreement: ['visit', 'negotiation', 'token', 'tokenAccounts', 'agreement', 'agreementAccounts'],
  Registration: ['negotiation', 'token', 'tokenAccounts', 'agreement', 'registration', 'registrationAccounts'],
  Possession: ['token', 'agreement', 'agreementAccounts', 'registration', 'registrationAccounts', 'possession'],
}

const FAMILY = ['wife', 'parents', 'wife and kids', 'family', 'brother', 'father', 'husband']
const OBJECTIONS = ['felt the price is above budget', 'wants a higher floor', 'prefers an east-facing unit', 'is worried about parking', 'wants an earlier possession', 'is comparing with another project in {loc}', 'is unsure about the loan amount', 'found the maintenance charges high']
const DISCOUNTS = ['₹2 L off on the base rate', 'two free covered parkings', 'floor rise waived', 'a 30-day payment plan', '₹1.5 L off and free registration', 'GST absorbed on the first slab']
const LOANS = ['HDFC', 'SBI', 'ICICI', 'Axis Bank', 'LIC HFL']
const PAYMENT_MODES = ['UPI', 'NEFT', 'cheque', 'RTGS']
const FACINGS = ['east', 'north', 'north-east', 'west']
const CALLBACKS = ['this evening around 7', 'tomorrow at 11 AM', 'on Saturday morning', 'after 6 PM today', 'on Monday after lunch', 'tomorrow evening']
const TIMES = ['twice', 'thrice', '3 times', 'twice today']
const TOWERS = ['A', 'B', 'C']

const hashOf = (text: string) => [...text].reduce((hash, char) => (Math.imul(hash, 31) + char.charCodeAt(0)) | 0, 7)
const choose = <TItem,>(rand: Rand, list: readonly TItem[]): TItem => list[Math.floor(rand() * list.length)]
const between = (rand: Rand, [min, max]: [number, number]) => min + Math.floor(rand() * (max - min + 1))

const roundToken = (amount: number) => inrShort(Math.max(100000, Math.round((amount * 0.01) / 50000) * 50000))

function futureSlot(from: number, rand: Rand, hours: number[]): { text: string; time: number } {
  const date = new Date(from + between(rand, [1, 5]) * 86400000)
  date.setHours(choose(rand, hours), choose(rand, [0, 30]), 0, 0)
  const day = date.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })
  const time = date.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true }).toUpperCase()
  return { text: `${day}, ${time}`, time: date.getTime() }
}

function render(line: string, tokens: Record<string, string>): string {
  const fill = (text: string) => text.replace(/\{(\w+)\}/g, (match, key: string) => tokens[key] ?? match)
  return fill(fill(line))
}

const memberOf = (name: string) => members.find(member => member.name === name)

function compose(path: Phase[], record: Row, baseTokens: Record<string, string>, rand: Rand): SeedEntry[] {
  const used = new Map<Phase, Set<number>>()
  const authors: Record<Author, string> = { exec: String(record.exec || MANAGER_NAME), manager: MANAGER_NAME, accounts: ACCOUNTS_NAME }
  const entries: SeedEntry[] = []
  let cursor = Date.parse(record.created)
  let earliest = 0
  if (Number.isNaN(cursor)) cursor = Date.parse(TODAY_ISO)
  const cap = Date.parse(TODAY_ISO)
  path.slice(-MAX_SEED_NOTES).forEach((current, index) => {
    const taken = used.get(current) ?? new Set<number>()
    used.set(current, taken)
    let pick = Math.floor(rand() * current.lines.length)
    while (taken.has(pick) && taken.size < current.lines.length) pick = (pick + 1) % current.lines.length
    taken.add(pick)
    const date = new Date(cursor + between(rand, current.gap) * 60000)
    if (date.getHours() < 9 || date.getHours() >= 21) date.setHours(9 + Math.floor(rand() * 11), Math.floor(rand() * 60), 0, 0)
    const at = Math.max(date.getTime(), cursor + (index ? 300000 : 0), earliest)
    cursor = at
    const visit = futureSlot(at, rand, [11, 12, 15, 16, 17])
    const meet = futureSlot(at, rand, [11, 16, 18, 19])
    const line = current.lines[pick]
    if (line.includes('{visit}')) earliest = visit.time + 10800000
    if (line.includes('{meet}')) earliest = meet.time + 7200000
    const tokens = { ...baseTokens, visit: visit.text, meet: meet.text, when: choose(rand, CALLBACKS), times: choose(rand, TIMES) }
    const name = authors[current.author]
    entries.push({ at: new Date(at).toISOString(), kind: current.kind, authorName: name, authorEmail: memberOf(name)?.email ?? '', body: render(line, tokens) })
  })
  const overflow = entries.filter(entry => Date.parse(entry.at) > cap).length
  if (overflow) {
    entries.forEach((entry, index) => {
      if (Date.parse(entry.at) > cap) entry.at = new Date(cap - (entries.length - index) * 1020000).toISOString()
    })
  }
  return entries
}

export function leadSeedTimeline(record: Row, statusId: string): SeedEntry[] {
  const rand = mulberry(hashOf(String(record.id)))
  const first = String(record.name).split(' ')[0]
  const project = String(record.project)
  const baseTokens = {
    first,
    name: String(record.name),
    source: String(record.source),
    config: String(record.config),
    project,
    budget: inrShort(Number(record.budget) || 0),
    city: String(record.city),
    loc: PROJ_INFO[project]?.loc ?? String(record.city),
    exec: String(record.exec).split(' ')[0],
    facing: choose(rand, FACINGS),
    loan: choose(rand, LOANS),
    family: choose(rand, FAMILY),
    obj: choose(rand, OBJECTIONS),
    disc: choose(rand, DISCOUNTS),
    mode: choose(rand, PAYMENT_MODES),
    token: roundToken(Number(record.budget) || 0),
    unit: `Tower ${choose(rand, TOWERS)}, ${choose(rand, [4, 6, 8, 9, 11, 12, 14])}0${choose(rand, [1, 2, 3, 4])}`,
  }
  const path = (LEAD_PATHS[statusId] ?? LEAD_PATHS['pre-interested']).map(name => LEAD_PHASES[name])
  return compose(path, record, baseTokens, rand)
}

export function dealSeedTimeline(record: Row): SeedEntry[] {
  const rand = mulberry(hashOf(String(record.id)))
  const value = Number(record.value) || 0
  const baseTokens = {
    first: String(record.customer).split(' ')[0],
    name: String(record.customer),
    project: String(record.project),
    unit: String(record.unit),
    value: inrShort(value),
    token: roundToken(value),
    loan: choose(rand, LOANS),
    family: choose(rand, FAMILY),
    disc: choose(rand, DISCOUNTS),
    mode: choose(rand, PAYMENT_MODES),
  }
  const path = (DEAL_PATHS[String(record.stage)] ?? DEAL_PATHS.Enquiry).map(name => DEAL_PHASES[name])
  return compose(path, record, baseTokens, rand)
}
