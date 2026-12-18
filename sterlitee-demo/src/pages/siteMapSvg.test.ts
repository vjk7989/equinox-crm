import { describe, expect, it } from 'vitest'
import { isPlaceholder, layoutTiles, mapSize, statusFill, TILE_GAP, TILE_HEIGHT, TILE_WIDTH } from './siteMapSvg'

const units = [{ id: 'U-10', unitNo: '10', status: 'Sold' }, { id: 'U-9', unitNo: '9', status: 'Available' }, { id: 'U-51', unitNo: '51 & 52', status: 'Hold' }]

describe('placeholder site map (#46)', () => {
  it('orders tiles by villa number, not by text, and labels clubbed villas 51/52', () => {
    expect(layoutTiles(units, []).map(tile => tile.label)).toEqual(['9', '10', '51/52'])
  })

  it('lays tiles out in a grid that wraps at the column count', () => {
    const tiles = layoutTiles(units, [], 2)
    expect([tiles[0].x, tiles[0].y]).toEqual([TILE_GAP, TILE_GAP])
    expect([tiles[1].x, tiles[1].y]).toEqual([TILE_GAP * 2 + TILE_WIDTH, TILE_GAP])
    expect([tiles[2].x, tiles[2].y]).toEqual([TILE_GAP, TILE_GAP * 2 + TILE_HEIGHT])
  })

  it('colours by status: built-in colours, admin colour names, and a fallback', () => {
    expect(statusFill('Available', [])).toBe('#2e9f5b')
    expect(statusFill('c-abc123', [{ id: 'c-abc123', label: 'Reserved', color: 'blue' }])).toBe('#3b82f6')
    expect(statusFill('Mystery', [])).toBe('#9aa3af')
  })

  it('sizes the canvas to the grid, with room for an empty list', () => {
    expect(mapSize(3, 8).height).toBe(TILE_HEIGHT + TILE_GAP * 2)
    expect(mapSize(0).width).toBe(TILE_WIDTH + TILE_GAP * 2)
    expect(mapSize(9, 8).height).toBe(2 * TILE_HEIGHT + TILE_GAP * 3)
  })

  it('placeholder flag is 1 or true only', () => {
    expect(isPlaceholder({ placeholder: 1 })).toBe(true)
    expect(isPlaceholder({ placeholder: true })).toBe(true)
    expect(isPlaceholder({ placeholder: 0 })).toBe(false)
    expect(isPlaceholder({})).toBe(false)
    expect(isPlaceholder(null)).toBe(false)
  })
})
