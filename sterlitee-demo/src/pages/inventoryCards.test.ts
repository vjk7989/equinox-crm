import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = readFileSync(fileURLToPath(new URL('./Inventory.tsx', import.meta.url)), 'utf8')

describe('villa cards and site map (#46)', () => {
  it('cards show area with a dash when zero, facing and the grand total', () => {
    expect(source).toContain("unit.plotArea > 0 ? `${unit.plotArea} sq ft` : '–'")
    expect(source).toContain("unit.facing || '–'")
    expect(source).toContain("inr(sheets.get(unit.id)!.grandTotal) : '–'")
  })

  it('the Site map tab shows the uploaded image from Storage, or a generated placeholder when no path is set', () => {
    expect(source).toContain("<Segmented label=\"Villa view\"")
    expect(source).toContain("{ id: 'map', label: 'Site map'")
    expect(source).toContain('<PlaceholderMap units={units}')
    expect(source).toContain("if (!siteMapPath) return")
    expect(source).toContain('getDownloadURL(ref(storage, siteMapPath))')
  })
})

describe('placeholder badges (#46)', () => {
  const read = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8')
  it('villa card, cost sheet and deal page flag placeholder records', () => {
    expect(source).toContain('Price not confirmed')
    expect(read('./UnitCostSheet.tsx')).toContain('isPlaceholder(unit)')
    expect(read('./RecordPage.tsx')).toContain('isPlaceholder(record)')
  })

  it('the placeholder map notes where to upload the real plan', () => {
    expect(source).toContain('Placeholder layout — upload the real site plan in Settings → CRM Settings → System')
  })
})
