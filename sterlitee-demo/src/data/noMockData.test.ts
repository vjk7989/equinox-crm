import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import * as D from './index'
import { RECORD_STORES } from './records'

const DATA_DIR = fileURLToPath(new URL('.', import.meta.url))
const FORBIDDEN = ['leads', 'deals', 'visits', 'payments', 'units', 'tasks', 'activities', 'members', 'EXECS', 'EXECUTIVES']

describe('mock data removed (B3)', () => {
  it('data/index.ts exports no generated record arrays or demo identities', () => {
    const names = Object.keys(D)
    expect(names.filter(name => FORBIDDEN.includes(name) || name.startsWith('DEMO_'))).toEqual([])
  })

  it('every exported array in data/index.ts is a list of option strings', () => {
    for (const [name, value] of Object.entries(D)) {
      if (Array.isArray(value)) expect(value.every(item => typeof item === 'string'), name).toBe(true)
    }
  })

  it.each(Object.keys(RECORD_STORES))('the %s record store has an empty seed', id => {
    const store = RECORD_STORES[id as keyof typeof RECORD_STORES]
    expect(store.merge(store.empty)).toEqual([])
  })

  it('no file in src/data uses Math.random', () => {
    const offenders = readdirSync(DATA_DIR)
      .filter(name => /\.tsx?$/.test(name) && !name.endsWith('.test.ts'))
      .filter(name => readFileSync(join(DATA_DIR, name), 'utf8').includes('Math.random'))
    expect(offenders).toEqual([])
  })
})
