// The app writes a boolean; 1 is accepted too so a row never counts as live on one side and archived on the other.
export const isArchivedLead = (lead: Record<string, unknown> | null | undefined): boolean => lead?.archived === true || lead?.archived === 1
