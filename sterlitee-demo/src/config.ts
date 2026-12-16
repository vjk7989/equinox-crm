export const DOCUMENT_IDS = ['access', 'leads', 'deals', 'visits', 'payments', 'inventory', 'tasks', 'rates', 'templates', 'lead_settings', 'appearance'] as const
export type DocumentId = (typeof DOCUMENT_IDS)[number]
