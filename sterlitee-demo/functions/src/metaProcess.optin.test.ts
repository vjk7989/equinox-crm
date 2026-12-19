import { describe, expect, it } from 'vitest'
import { fetchMetaLead } from './metaProcess'

describe('fetchMetaLead', () => {
  it('asks for custom_disclaimer_responses and returns them', async () => {
    let requested = ''
    const lead = await fetchMetaLead('L1', 'tok', async url => {
      requested = url
      return { ok: true, status: 200, json: async () => ({ field_data: [], custom_disclaimer_responses: [{ checkbox_key: 'wa_opt_in', is_checked: true }] }) }
    })
    expect(new URL(requested).searchParams.get('fields')).toContain('custom_disclaimer_responses')
    expect(lead.custom_disclaimer_responses).toEqual([{ checkbox_key: 'wa_opt_in', is_checked: true }])
  })
})
