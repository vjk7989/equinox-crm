import { describe, expect, it, vi } from 'vitest'
import { BOOKED_UNIT_STATUS, CUSTOM_ID, DEFAULT_LISTS, MAX_ITEMS, MAX_LABEL, acceptsId, activeItems, colorOf, freshDefaultLists, idsWhere, labelOf, newCustomId, sanitizeLists, selectableLists } from './listsLib'

const ids = (items: readonly { id: string }[]) => items.map(item => item.id)

// The strings and order src/data/index.ts hard-coded before T15.
const OLD = {
  sources: ['Walk-in', 'IVR', 'Meta', 'Meta Lead Ad', 'Instagram Lead Ad', 'Google Ads', 'Website', 'Channel Partner'],
  temperatures: ['Hot', 'Warm', 'Cold'],
  configs: ['1BHK', '2BHK', '3BHK', '4BHK', 'Villa', 'Plot'],
  projects: ['Sterlitee Regal Park', 'Sterlitee Heights', 'Sterlitee Greens', 'Sterlitee Business Bay'],
  unitStatuses: ['Available', 'Hold', 'Booked', 'Sold', 'Not released'],
  dealStages: ['Enquiry', 'Site Visit', 'Negotiation', 'Token Paid', 'Agreement', 'Registration', 'Possession'],
  visitStatuses: ['Scheduled', 'Completed', 'No-show', 'Rescheduled', 'Cancelled'],
  paymentModes: ['NEFT', 'RTGS', 'Cheque', 'UPI', 'Cash', 'Card', 'TDS (26QB)'], // Cash and Card added by UX2-A4, TDS by P4-05
  milestones: ['Booking amount', 'On agreement', 'Plinth', 'Slab 1', 'Slab 2', 'Slab 3', 'Slab 4', 'Possession'],
}
type Name = keyof typeof OLD
const NAMES = Object.keys(OLD) as Name[]

describe('default lists = the old hard-coded strings', () => {
  it.each(NAMES)('%s keeps the old ids, labels and order', name => {
    expect(ids(DEFAULT_LISTS[name])).toEqual(OLD[name])
    expect(DEFAULT_LISTS[name].map(item => item.label)).toEqual(OLD[name])
  })

  it('every default item is a visible system item', () => {
    for (const name of NAMES) expect(DEFAULT_LISTS[name].every(item => item.active && item.system), name).toBe(true)
  })

  it('deal stages from Token Paid on count as bookings; Token Paid is the booking stage', () => {
    expect(idsWhere(DEFAULT_LISTS.dealStages, stage => stage.countsAsBooking)).toEqual(['Token Paid', 'Agreement', 'Registration', 'Possession'])
    expect(DEFAULT_LISTS.bookingStage).toBe('Token Paid')
  })

  it('unit status flags: bookable Available/Hold, locked Booked/Sold, available Available, tiles all but Not released', () => {
    const units = DEFAULT_LISTS.unitStatuses
    expect([idsWhere(units, u => u.bookable), idsWhere(units, u => u.locked), idsWhere(units, u => u.available), idsWhere(units, u => u.tile)]).toEqual([
      ['Available', 'Hold'], ['Booked', 'Sold'], ['Available'], ['Available', 'Hold', 'Booked', 'Sold'],
    ])
    expect(BOOKED_UNIT_STATUS).toBe('Booked')
  })

  it('visit states: Scheduled/Rescheduled open, Completed done, No-show cancelled (keeps event), Cancelled removes the event', () => {
    expect(DEFAULT_LISTS.visitStatuses.map(item => [item.id, item.state, item.removeEvent])).toEqual([
      ['Scheduled', 'open', false], ['Completed', 'done', false], ['No-show', 'cancelled', false], ['Rescheduled', 'open', false], ['Cancelled', 'cancelled', true],
    ])
  })

  it('freshDefaultLists returns a new copy each time', () => {
    const copy = freshDefaultLists()
    copy.sources[0].label = 'Changed'
    expect(freshDefaultLists().sources[0].label).toBe('Walk-in')
    expect(DEFAULT_LISTS.sources[0].label).toBe('Walk-in')
  })
})

describe('sanitizeLists', () => {
  it.each([undefined, null, 'x', [], {}])('%p -> defaults', raw => {
    expect(sanitizeLists(raw)).toEqual(DEFAULT_LISTS)
  })

  it('a list that is not an array falls back alone', () => {
    const result = sanitizeLists({ sources: 'Walk-in', configs: [{ id: 'c-duplex', label: 'Duplex' }] })
    expect(result.sources).toEqual(DEFAULT_LISTS.sources)
    expect(ids(result.configs)).toEqual(['c-duplex', ...OLD.configs])
  })

  it('renames, reorders, hides and colours built-in items; ids never change', () => {
    const result = sanitizeLists({ sources: [{ id: 'Meta', label: '  Facebook   / Instagram ', color: 'blue' }, { id: 'IVR', label: 'Phone', active: false }] })
    expect(result.sources.slice(0, 2)).toEqual([
      { id: 'Meta', label: 'Facebook / Instagram', active: true, color: 'blue', system: true },
      { id: 'IVR', label: 'Phone', active: false, system: true },
    ])
  })

  it('built-in items left out of the stored list come back at the end; they are never removed', () => {
    const result = sanitizeLists({ sources: [{ id: 'c-newspaper', label: 'Newspaper' }] })
    expect(ids(result.sources)).toEqual(['c-newspaper', ...OLD.sources])
  })

  it('a blank label on a built-in item keeps its built-in label; a custom item without a label is dropped', () => {
    const result = sanitizeLists({ sources: [{ id: 'Meta', label: '   ' }, { id: 'c-nolabel', label: '' }] })
    expect(result.sources[0].label).toBe('Meta')
    expect(ids(result.sources)).not.toContain('c-nolabel')
  })

  it(`labels are whitespace-collapsed and clipped to ${MAX_LABEL} characters`, () => {
    const result = sanitizeLists({ configs: [{ id: 'c-long1', label: 'x'.repeat(MAX_LABEL + 20) }] })
    expect(result.configs[0].label).toHaveLength(MAX_LABEL)
  })

  it('unknown non-custom ids, wrong-case built-in ids and duplicates are dropped', () => {
    const result = sanitizeLists({ sources: [{ id: 'Newspaper', label: 'Newspaper' }, { id: 'google ads', label: 'g' }, { id: 'Meta', label: 'One' }, { id: 'Meta', label: 'Two' }, { id: 5, label: 'n' }, 'junk'] })
    expect(ids(result.sources)).toEqual(['Meta', 'Walk-in', 'IVR', 'Meta Lead Ad', 'Instagram Lead Ad', 'Google Ads', 'Website', 'Channel Partner'])
    expect(result.sources[0].label).toBe('One')
  })

  it('an unknown colour is dropped', () => {
    expect(sanitizeLists({ sources: [{ id: 'Meta', label: 'Meta', color: '#ff0000' }] }).sources[0]).not.toHaveProperty('color')
  })

  it(`at most ${MAX_ITEMS} stored items are read; built-in items are still never lost`, () => {
    const customs = Array.from({ length: MAX_ITEMS + 10 }, (_, i) => ({ id: `c-item${String(i).padStart(3, '0')}`, label: `Item ${i}` }))
    const result = sanitizeLists({ configs: customs })
    expect(result.configs.filter(item => !item.system).length).toBeLessThanOrEqual(MAX_ITEMS)
    expect(OLD.configs.every(id => ids(result.configs).includes(id))).toBe(true)
  })

  it('items other code depends on are always active: Google Ads, Website, Enquiry, Available, Booked, Scheduled, Cancelled', () => {
    const hide = (list: string[]) => list.map(id => ({ id, label: id, active: false }))
    const result = sanitizeLists({ sources: hide(OLD.sources), dealStages: hide(OLD.dealStages), unitStatuses: hide(OLD.unitStatuses), visitStatuses: hide(OLD.visitStatuses) })
    expect(ids(activeItems(result.sources))).toEqual(['Google Ads', 'Website'])
    expect(ids(activeItems(result.dealStages))).toEqual(['Enquiry', 'Token Paid'])
    expect(ids(activeItems(result.unitStatuses))).toEqual(['Available', 'Booked'])
    expect(ids(activeItems(result.visitStatuses))).toEqual(['Scheduled', 'Cancelled'])
  })

  it('a list with everything hidden keeps its first item visible', () => {
    const result = sanitizeLists({ configs: OLD.configs.map(id => ({ id, label: id, active: false })) })
    expect(ids(activeItems(result.configs))).toEqual(['1BHK'])
  })

  it('flags come from the stored item, else the built-in default, else false', () => {
    const result = sanitizeLists({
      unitStatuses: [{ id: 'Hold', label: 'Hold', bookable: false }, { id: 'c-blocked', label: 'Blocked', locked: true }],
      visitStatuses: [{ id: 'c-onhold', label: 'On hold', state: 'paused', removeEvent: 'yes' }, { id: 'No-show', label: 'No-show', removeEvent: true }],
    })
    expect(result.unitStatuses.find(item => item.id === 'Hold')).toMatchObject({ bookable: false, locked: false, available: false, tile: true })
    expect(result.unitStatuses.find(item => item.id === 'c-blocked')).toMatchObject({ bookable: false, locked: true, available: false, tile: false, active: true })
    expect(result.visitStatuses.find(item => item.id === 'c-onhold')).toMatchObject({ state: 'open', removeEvent: false })
    expect(result.visitStatuses.find(item => item.id === 'No-show')).toMatchObject({ state: 'cancelled', removeEvent: true })
  })
})

describe('booking stage: exactly one, real, counting', () => {
  it('a custom stage can be the booking stage; it is forced to count and to be visible', () => {
    const result = sanitizeLists({ dealStages: [{ id: 'c-blocking', label: 'Blocking amount', countsAsBooking: false, active: false }], bookingStage: 'c-blocking' })
    expect(result.bookingStage).toBe('c-blocking')
    expect(result.dealStages.find(stage => stage.id === 'c-blocking')).toMatchObject({ countsAsBooking: true, active: true })
  })

  it('an unknown or non-string booking stage falls back to Token Paid', () => {
    expect(sanitizeLists({ bookingStage: 'c-missing' }).bookingStage).toBe('Token Paid')
    expect(sanitizeLists({ bookingStage: 7 }).bookingStage).toBe('Token Paid')
  })

  it('hiding Token Paid or unticking its booking flag is undone while it is the booking stage', () => {
    const result = sanitizeLists({ dealStages: [{ id: 'Token Paid', label: 'Token', active: false, countsAsBooking: false }] })
    expect(result.dealStages.find(stage => stage.id === 'Token Paid')).toMatchObject({ active: true, countsAsBooking: true, label: 'Token' })
  })

  it('there is always exactly one booking stage value', () => {
    for (const raw of [{}, { bookingStage: 'Agreement' }, { bookingStage: '' }]) {
      const result = sanitizeLists(raw)
      expect(typeof result.bookingStage).toBe('string')
      expect(result.dealStages.filter(stage => stage.id === result.bookingStage)).toHaveLength(1)
    }
  })
})

describe('labelOf / colorOf / acceptsId', () => {
  const sources = sanitizeLists({ sources: [{ id: 'Meta', label: 'Facebook', color: 'blue' }] }).sources

  it('labelOf shows the admin label, and an unknown id (old record) as itself', () => {
    expect(labelOf(sources, 'Meta')).toBe('Facebook')
    expect(labelOf(sources, 'Fax')).toBe('Fax')
    expect(colorOf(sources, 'Meta')).toBe('blue')
    expect(colorOf(sources, 'Walk-in')).toBeUndefined()
  })

  it('acceptsId: built-in ids and well-formed custom ids; rejects Newspaper and malformed custom ids', () => {
    const builtIn = ids(DEFAULT_LISTS.sources)
    expect(acceptsId(builtIn, 'Google Ads')).toBe(true)
    expect(acceptsId(builtIn, 'c-abcd')).toBe(true)
    expect(acceptsId(builtIn, `c-${'a'.repeat(24)}`)).toBe(true)
    for (const id of ['Newspaper', 'c-abc', `c-${'a'.repeat(25)}`, 'c-ABCD', 'c-ab_cd', 'C-abcd', '', 'google ads']) expect(acceptsId(builtIn, id), id).toBe(false)
  })
})

describe('newCustomId', () => {
  it('returns a well-formed id not already taken', () => {
    const id = newCustomId(['c-aaaaaa'])
    expect(id).toMatch(CUSTOM_ID)
    expect(id).not.toBe('c-aaaaaa')
  })

  it('a stuck random source still terminates with an unused, well-formed id', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_780_000_000_000)
    try {
      const first = newCustomId(['c-aaaaaa'], () => 0)
      expect(first).toMatch(CUSTOM_ID)
      expect(first).not.toBe('c-aaaaaa')
      const second = newCustomId(['c-aaaaaa', first], () => 0)
      expect(second).toMatch(CUSTOM_ID)
      expect(second).not.toBe(first)
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('with nothing taken the random id is used', () => {
    expect(newCustomId([], () => 0)).toBe('c-aaaaaa')
  })
})

describe('admin-created lists', () => {
  const made = (custom: unknown) => sanitizeLists({ custom }).custom
  it('seeds the sales lists when the document has no custom key, and keeps the admin empty set when it has', () => {
    expect(Object.keys(sanitizeLists({}).custom)).toEqual(['c-lossreasons', 'c-competitors', 'c-fundingsources', 'c-purchasetimelines'])
    expect(ids(sanitizeLists({}).custom['c-fundingsources'].items).length).toBe(3)
    expect(made({})).toEqual({})
  })
  it('creates a list, keeps item order and colour, and deletes by omission', () => {
    const list = made({ 'c-mylist': { label: ' Pets ', module: 'leads', items: [{ id: 'c-bbbb', label: 'Dog', color: 'red' }, { id: 'c-aaaa', label: 'Cat', active: false }] } })['c-mylist']
    expect(list.label).toBe('Pets')
    expect(ids(list.items)).toEqual(['c-bbbb', 'c-aaaa'])
    expect(list.items[0].color).toBe('red')
    expect(list.items[1].active).toBe(false)
    expect(made({ 'c-mylist': { label: 'Pets', module: 'leads', items: [] } })['c-mylist'].items).toEqual([])
    expect(made({})['c-mylist']).toBeUndefined()
  })
  it('drops unknown keys, bad ids, unnamed lists and foreign module tags', () => {
    const result = made({ 'bad id': { label: 'x', items: [] }, 'c-noname': { label: ' ', items: [] }, 'c-okok': { label: 'Ok', module: 'nope', junk: 1, items: [{ id: 'Available', label: 'sys' }, { id: 'c-good', label: 'Good', extra: 1 }] } })
    expect(Object.keys(result)).toEqual(['c-okok'])
    expect(result['c-okok'].module).toBe('general')
    expect(result['c-okok']).not.toHaveProperty('junk')
    expect(result['c-okok'].items).toEqual([{ id: 'c-good', label: 'Good', active: true }])
  })
  it('never marks admin items as system and caps items and labels', () => {
    const items = Array.from({ length: MAX_ITEMS + 5 }, (_, index) => ({ id: `c-i${String(index).padStart(3, '0')}`, label: 'L'.repeat(MAX_LABEL + 10) + index, system: true }))
    const list = made({ 'c-big1': { label: 'Big', module: 'deals', items } })['c-big1']
    expect(list.items.length).toBe(MAX_ITEMS)
    expect(list.items.every(item => !item.system && item.label.length <= MAX_LABEL)).toBe(true)
  })
  it('refuses to delete a built-in item in a built-in list', () => {
    const result = sanitizeLists({ unitStatuses: [{ id: 'Hold', label: 'Paused', color: 'blue' }] })
    expect(ids(result.unitStatuses)).toEqual(['Hold', 'Available', 'Booked', 'Sold', 'Not released'])
    expect(result.unitStatuses[0].label).toBe('Paused')
  })
  it('reorders built-in lists', () => {
    const base = freshDefaultLists().temperatures
    expect(ids(sanitizeLists({ temperatures: [...base].reverse() }).temperatures)).toEqual(['Cold', 'Warm', 'Hot'])
  })
})

describe('selectableLists', () => {
  it('offers built-in lists by name and admin lists by id', () => {
    const lists = sanitizeLists({ custom: { 'c-pets': { label: 'Pets', module: 'general', items: [] } } })
    const options = selectableLists(lists)
    expect(options).toContainEqual({ id: 'sources', label: 'Lead sources' })
    expect(options).toContainEqual({ id: 'c-pets', label: 'Pets' })
  })
})

describe('lists that may be empty', () => {
  it('keeps channelPartners: [] empty and does not invent an active item', () => {
    expect(sanitizeLists({ ...freshDefaultLists(), channelPartners: [] }).channelPartners).toEqual([])
  })
})
