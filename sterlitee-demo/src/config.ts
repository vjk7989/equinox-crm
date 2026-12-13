const env = import.meta.env

export const SUPABASE_URL: string = (env.VITE_SUPABASE_URL as string | undefined)?.trim() || 'https://mzqfsvlaavbroxuntmiz.supabase.co'
export const SUPABASE_PUBLISHABLE_KEY: string = (env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim() || 'sb_publishable_73lN2jJIxpjtodFir_q6BA_EhNb3I-z'
export const DOCUMENT_IDS = ['access', 'leads', 'deals', 'visits', 'payments', 'templates', 'lead_settings', 'appearance', 'cp_empanelments', 'cp_registrations'] as const
export type DocumentId = (typeof DOCUMENT_IDS)[number]
