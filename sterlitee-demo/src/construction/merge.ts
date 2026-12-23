// One rule for every form here: what was loaded, what was typed, what is newest. What this person changed stays,
// down to the single field, role or list entry; everything else is taken from the newest copy.
import { useRef, useState } from 'react'

type Obj = Record<string, unknown>
const isObj = (value: unknown): value is Obj => Boolean(value) && Object.getPrototypeOf(value) === Object.prototype
const byId = (list: unknown[]) => list.every(item => isObj(item) && typeof item.id === 'string')
const plain = (list: unknown[]) => list.every(item => !isObj(item))
const keysOf = (...objects: Obj[]) => [...new Set(objects.flatMap(Object.keys))]
const keyed = (list: unknown[]): Obj => Object.fromEntries((list as Obj[]).map(item => [item.id as string, item]))

// Key order does not count: a stored map can come back in another one.
export function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]))
  if (isObj(a)) return isObj(b) && keysOf(a, b).every(key => same(a[key], b[key]))
  return Object.is(a, b)
}

export function merge3<T>(base: T, mine: T, theirs: T): T {
  if (same(mine, base)) return theirs
  if (same(theirs, base)) return mine
  if (Array.isArray(base) && Array.isArray(mine) && Array.isArray(theirs)) {
    if (byId(base) && byId(mine) && byId(theirs)) return Object.values(merge3(keyed(base), { ...keyed(theirs), ...changedEntries(keyed(base), keyed(mine), keyed(theirs)) }, keyed(theirs))) as T
    if (plain(base) && plain(mine) && plain(theirs)) {
      return [...theirs.filter(item => mine.includes(item) || !base.includes(item)), ...mine.filter(item => !base.includes(item) && !theirs.includes(item))] as T
    }
  }
  if (isObj(base) && isObj(mine) && isObj(theirs)) {
    return Object.fromEntries(keysOf(theirs, mine).map(key => [key, merge3(base[key], mine[key], theirs[key])]).filter(([, value]) => value !== undefined)) as T
  }
  return mine
}
// The newest entries with this person's changes laid over them; the ones they took away are gone.
function changedEntries(base: Obj, mine: Obj, theirs: Obj): Obj {
  return Object.fromEntries(keysOf(theirs, mine).map(key => [key, merge3(base[key], mine[key], theirs[key])]).filter(([, value]) => value !== undefined))
}

// The base to keep once the newest copy has been seen: it moves on, except where this person has changed something.
export function rebase<T>(base: T, view: T, newest: T): T {
  if (same(view, base) || same(view, newest)) return newest
  if (Array.isArray(base) && Array.isArray(view) && Array.isArray(newest)) {
    if (byId(base) && byId(view) && byId(newest)) return Object.values(rebase(keyed(base), keyed(view), keyed(newest))) as T
    if (plain(base) && plain(view) && plain(newest)) {
      return [...newest.filter(item => !view.includes(item) || base.includes(item)), ...base.filter(item => !view.includes(item) && !newest.includes(item))] as T
    }
  }
  if (isObj(base) && isObj(view) && isObj(newest)) {
    return Object.fromEntries(keysOf(newest, base).map(key => [key, rebase(base[key], view[key], newest[key])]).filter(([, value]) => value !== undefined)) as T
  }
  return base
}

// What was just saved stands until the copy read back differs from the one that was saved over.
export function useSaved<T>(stored: T) {
  const saved = useRef<{ over: T; fields: T } | null>(null)
  return {
    seen: saved.current && same(stored, saved.current.over) ? saved.current.fields : stored,
    hold: (fields: T) => { saved.current = { over: stored, fields } },
  }
}

// A form held on this screen only.
export function useMerged<T>(stored: T) {
  const { seen, hold } = useSaved(stored)
  const [typed, setTyped] = useState<{ base: T; fields: T } | null>(null)
  const latest = useRef(typed)
  latest.current = typed
  const value = typed ? merge3(typed.base, typed.fields, seen) : seen
  const write = (next: { base: T; fields: T } | null) => { latest.current = next; setTyped(next) }
  return {
    value,
    set: (fields: T) => write({ base: typed ? rebase(typed.base, value, seen) : seen, fields }),
    // After a save: only what was typed while it was on its way remains to be saved.
    settle: (sent: T) => {
      const now = latest.current
      hold(sent)
      write(now && !same(now.fields, sent) ? { base: sent, fields: now.fields } : null)
    },
  }
}
