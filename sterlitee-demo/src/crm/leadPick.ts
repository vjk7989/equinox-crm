type Row = Record<string, any>

export const ARCHIVED_ONLY_MESSAGE = 'Only archived leads match. Restore the lead first.'

const phoneTail = (text: string) => text.replace(/\D/g, '').replace(/^91(?=\d{5})/, '').slice(-10)

// Live leads that match the search, plus whether only archived leads would have matched.
export function searchLeads(leads: Row[], archivedLeads: Row[], search: string): { matches: Row[]; onlyArchived: boolean } {
  const needle = search.trim().toLowerCase()
  if (!needle) return { matches: [], onlyArchived: false }
  const hit = (lead: Row) => String(lead.name ?? '').toLowerCase().includes(needle) || (/\d/.test(needle) && String(lead.phone ?? '').replace(/\D/g, '').slice(-10).includes(phoneTail(needle)))
  const matches = leads.filter(hit).slice(0, 8)
  return { matches, onlyArchived: matches.length === 0 && archivedLeads.some(hit) }
}

// The staff option (an email) that owns the lead: by email ignoring case, then by the owner's name.
export function leadOwnerOption(lead: Row, options: readonly string[], labels: Record<string, string> = {}): string | undefined {
  const email = String(lead.execEmail ?? '').trim().toLowerCase()
  const name = String(lead.exec ?? '').trim().toLowerCase()
  return options.find(option => email && option.toLowerCase() === email) ?? options.find(option => name && String(labels[option] ?? '').trim().toLowerCase() === name)
}
