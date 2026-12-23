// What is typed on site is kept on the phone until it is sent. IndexedDB, because chosen photos are too big for localStorage.
const DB = 'sterlitee-construction'
const STORE = 'drafts'
// Used where the browser has no IndexedDB: lasts as long as the tab.
const memory = new Map<string, unknown>()
const WAIT_MS = 5_000

function run<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    // A store that never answers must not hold up a send or the Sign out button.
    setTimeout(() => reject(new Error('The phone store did not answer')), WAIT_MS)
    const open = indexedDB.open(DB, 1)
    open.onupgradeneeded = () => { open.result.createObjectStore(STORE) }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction(STORE, mode)
        const request = work(tx.objectStore(STORE))
        tx.oncomplete = () => { db.close(); resolve(request.result as T) }
        tx.onabort = tx.onerror = () => { db.close(); reject(tx.error) }
      } catch (error) { db.close(); reject(error) }
    }
  })
}
const kept = () => typeof indexedDB !== 'undefined'

export async function readDraft<T>(key: string): Promise<T | undefined> {
  return kept() ? run<T | undefined>('readonly', store => store.get(key)) : memory.get(key) as T | undefined
}
export async function writeDraft(key: string, value: unknown): Promise<void> {
  if (kept()) await run('readwrite', store => store.put(value, key))
  else memory.set(key, value)
}
export async function dropDraft(key: string): Promise<void> {
  if (kept()) await run('readwrite', store => store.delete(key))
  else memory.delete(key)
}
export async function draftKeys(prefix: string): Promise<string[]> {
  const all = kept() ? await run<IDBValidKey[]>('readonly', store => store.getAllKeys()) : [...memory.keys()]
  return all.map(String).filter(key => key.startsWith(prefix))
}
// Keys begin with the person's email, so each person sees only their own. These two are not typed entries.
const isEntry = (key: string) => !['cache', 'project'].includes(key.split('|')[1])
export const unsentKeys = async (email: string) => (await draftKeys(`${email}|`)).filter(isEntry)

// Everything this person left on the phone: at Sign out, or when their account is closed.
export async function clearConstructionDrafts(email: string): Promise<void> {
  for (const key of await draftKeys(`${email}|`)) await dropDraft(key)
}

// Drops entries not touched for `days`; returns how many of this person's went.
export async function expireDrafts(email: string, days: number, now = Date.now()): Promise<number> {
  let mine = 0
  for (const key of (await draftKeys('')).filter(isEntry)) {
    const savedAt = (await readDraft<{ savedAt?: number }>(key))?.savedAt
    if (savedAt === undefined || now - savedAt <= days * 86_400_000) continue
    await dropDraft(key)
    if (key.startsWith(`${email}|`)) mine += 1
  }
  return mine
}
