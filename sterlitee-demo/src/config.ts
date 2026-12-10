const FALLBACK_SHARED_STORE_URL = 'https://jsonblob.com/api/jsonBlob/01a25eb5-42f4-7a87-b565-901de0f0321a'

export const SHARED_STORE_URL: string = (import.meta.env.VITE_SHARED_STORE_URL as string | undefined)?.trim() || FALLBACK_SHARED_STORE_URL
