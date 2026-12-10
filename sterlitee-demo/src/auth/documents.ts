import type { DocumentId } from '../config'
import { DEALS_STORE, LEADS_STORE, type RecordsDoc } from '../data/records'
import { clearAccessData, isAccessDataKey, loadAccessData, sanitizeAccessData, saveAccessData, EMPTY_DATA, type AccessData } from './directory'

export type Documents = { access: AccessData; leads: RecordsDoc; deals: RecordsDoc }

export type DocumentSpec<TData> = {
  empty: TData
  fromRemote: (raw: unknown) => TData
  toRemote: (data: TData) => object
  readLocal: () => TData
  writeLocal: (data: TData) => void
  clearLocal: () => void
  isLocalKey: (key: string | null) => boolean
}

const accessSpec: DocumentSpec<AccessData> = {
  empty: EMPTY_DATA,
  fromRemote: sanitizeAccessData,
  toRemote: data => ({ version: 1, updatedAt: Date.now(), roles: data.roles, users: data.users, overrides: data.overrides, removed: data.removed }),
  readLocal: loadAccessData,
  writeLocal: saveAccessData,
  clearLocal: clearAccessData,
  isLocalKey: isAccessDataKey,
}

export const DOCUMENT_SPECS: { [K in DocumentId]: DocumentSpec<Documents[K]> } = { access: accessSpec, leads: LEADS_STORE, deals: DEALS_STORE }

export const blankRemote = <K extends DocumentId>(id: K): object => DOCUMENT_SPECS[id].toRemote(DOCUMENT_SPECS[id].empty)
