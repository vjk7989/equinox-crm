const FALLBACK_SHARED_STORE_URL = ''

export const SHARED_STORE_URL: string = (import.meta.env.VITE_SHARED_STORE_URL as string | undefined)?.trim() || FALLBACK_SHARED_STORE_URL
