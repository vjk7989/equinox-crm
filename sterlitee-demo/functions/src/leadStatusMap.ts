// Old status values stored on existing leads, mapped to the current status ids. Copy of LEGACY_STATUS_IDS in src/crm/leadStatuses.ts
// (the functions cannot import src); keep the two in step.
const LEGACY_STATUS_IDS: Record<string, string> = {
  New: 'pre-fresh',
  Contacted: 'pre-callback',
  'Site Visit Scheduled': 'sm-sv-scheduled',
  'Site Visit Done': 'sm-fresh-visit-done',
  Negotiation: 'sm-negotiation',
  Booked: 'sm-sold',
  Lost: 'sm-lost',
  'pre-lost': 'pre-not-interested',
  'pre-junk': 'pre-false-enquiry',
  'pre-gmeet-fixed': 'sm-sv-scheduled',
  'pre-sv-scheduled': 'sm-sv-scheduled',
  'sm-svdnb': 'sm-fresh-visit-done',
  'sm-rvdnb': 'sm-revisit-done',
  'sm-booking-fo': 'sm-negotiation',
  'sm-booked': 'sm-sold',
}

// The current status id for a stored value: legacy labels and ids map forward, anything else is returned as is.
export const normaliseStatus = (value: unknown): string => {
  const raw = typeof value === 'string' ? value : ''
  return Object.prototype.hasOwnProperty.call(LEGACY_STATUS_IDS, raw) ? LEGACY_STATUS_IDS[raw] : raw
}
