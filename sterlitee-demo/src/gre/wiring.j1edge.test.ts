import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_GRE } from '../../functions/src/crm/greLib'
import { DEFAULT_CRM_SETTINGS, sanitizeCrmSettings } from '../crm/crmSettings'

// J1.3 edges: settings key, settings sections, record panel and function barrel are wired.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('J1.3 wiring', () => {
  it('crm settings carry a gre key with the defaults, and sanitise junk back to the defaults', () => {
    expect(DEFAULT_CRM_SETTINGS.gre).toEqual(DEFAULT_GRE)
    expect(sanitizeCrmSettings({}).gre).toEqual(DEFAULT_GRE)
    expect(sanitizeCrmSettings({ gre: 'junk' }).gre).toEqual(DEFAULT_GRE)
    expect(sanitizeCrmSettings({ gre: { permissions: { readLeads: true } } }).gre.permissions.readLeads).toBe(true)
  })
  it('the safe defaults keep lead and visit reads and own history off', () => {
    expect(DEFAULT_GRE.permissions).toMatchObject({ readLeads: false, readVisits: false, ownHistory: false })
  })
  it('CrmSettings registers the GRE sections', () => {
    expect(read('../pages/CrmSettings.tsx')).toMatch(/\.\.\.greSections/)
  })
  it('the functions barrel exports the desk callables and greSubmit', () => {
    expect(read('../../functions/src/index.ts')).toMatch(/export \* from '\.\/phase3\/greExports'/)
    const barrel = read('../../functions/src/phase3/greExports.ts')
    for (const name of ['greConfig', 'greLookup', 'greToday', 'greRecords', 'greSubmit']) expect(barrel).toContain(name)
  })
  it('RecordPage mounts GreCheckinPanel for leads and visits', () => {
    const page = read('../pages/RecordPage.tsx')
    expect(page).toMatch(/import \{[^}]*GreCheckinPanel[^}]*\} from '\.\.\/gre\/GreCheckinPanel'/)
    expect(page).toMatch(/<GreCheckinPanel[^>]*field=\{lead \? 'leadId' : 'visitId'\}/)
    expect(page).toMatch(/ownOnlyEmail=/)
  })
  it('src/gre never pulls in the CRM data stores', () => {
    for (const file of ['GreDeskApp.tsx', 'greApi.ts', 'useDeskRole.ts']) expect(read(`./${file}`)).not.toMatch(/useSharedDocuments|crmCollections|from '\.\.\/App'/)
  })
})
