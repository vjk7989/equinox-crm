// The app writes a boolean; 1 is accepted too so a row never counts as live on one side and archived on the other.
export const isArchivedLead = (lead: Record<string, unknown> | null | undefined): boolean => lead?.archived === true || lead?.archived === 1

// Details erased on request (privacy/erase.ts). Such a lead stays as it was left: nothing is attached, restored or merged.
export const isErasedLead = (lead: Record<string, unknown> | null | undefined): boolean => !!lead?.erasedAt

// An id made from a phone number stays taken after an erase, so the next lead gets the next free one.
export async function unerasedLeadId(read: (id: string) => Promise<Record<string, unknown> | undefined>, id: string): Promise<string> {
  for (let next = id, turn = 2; ; next = `${id}-${turn++}`) if (!isErasedLead(await read(next))) return next
}
