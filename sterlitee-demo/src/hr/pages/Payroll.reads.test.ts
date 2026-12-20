import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./Payroll.tsx', import.meta.url), 'utf8')

describe('Payroll page reads', () => {
  it('does not listen to every hr_private document when the page opens', () => {
    expect(source).not.toMatch(/useCollection<[^>]*>\('hr_private'/)
  })
  it('reads hr_private only when a register is downloaded', () => {
    expect(source).toMatch(/downloadRegister[\s\S]*getDocs\(collection\(db, 'hr_private'\)\)/)
  })
})
