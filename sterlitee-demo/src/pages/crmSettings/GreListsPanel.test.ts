import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DEFAULT_GRE, GRE_LIST_SEEDS, sanitizeGre } from '../../../functions/src/crm/greLib'
import { GreListsPanel, greCustomDraft, greListErrors } from './GreListsPanel'

describe('GRE lists panel', () => {
  it('materialises every seed and shows editors for mapped GRE lists', () => {
    const custom = greCustomDraft(undefined)
    expect(Object.keys(custom)).toEqual(Object.keys(GRE_LIST_SEEDS))
    expect(greCustomDraft({ 'c-grefacing': { label: 'Mine', module: 'general', items: [] } })['c-grefacing'].label).toBe('Mine')
    const html = renderToStaticMarkup(createElement(GreListsPanel, { gre: sanitizeGre(DEFAULT_GRE), onGre: () => undefined, custom, onCustom: () => undefined, savedCustom: {} }))
    expect(html).toContain('Edited in Lead options')
    expect(html).toContain('Masala Chai')
    expect(greListErrors(sanitizeGre(DEFAULT_GRE), custom)).toEqual([])
  })
})
