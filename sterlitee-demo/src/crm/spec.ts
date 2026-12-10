export type DocumentSpec<TData> = {
  empty: TData
  fromRemote: (raw: unknown) => TData
  toRemote: (data: TData) => object
  readLocal: () => TData
  writeLocal: (data: TData) => void
  clearLocal: () => void
  isLocalKey: (key: string | null) => boolean
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export function createSpec<TData>(config: { storageKey: string; empty: TData; fromRemote: (raw: unknown) => TData; toRemote: (data: TData) => object }): DocumentSpec<TData> {
  const { storageKey, empty, fromRemote, toRemote } = config
  return {
    empty,
    fromRemote,
    toRemote,
    readLocal: () => {
      try {
        const value = localStorage.getItem(storageKey)
        return value ? fromRemote(JSON.parse(value)) : empty
      } catch {
        return empty
      }
    },
    writeLocal: data => {
      try {
        localStorage.setItem(storageKey, JSON.stringify(toRemote(data)))
      } catch {
        return
      }
    },
    clearLocal: () => {
      try {
        localStorage.removeItem(storageKey)
      } catch {
        return
      }
    },
    isLocalKey: key => key === null || key === storageKey,
  }
}
