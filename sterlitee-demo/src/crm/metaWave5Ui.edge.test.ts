import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const callable = vi.fn()
vi.mock('firebase/functions', () => ({ httpsCallable: vi.fn((_functions: unknown, name: string) => (data: unknown) => callable(name, data)) }))
vi.mock('../firebase', () => ({ functions: {} }))

import { PREVIEW_FORMATS, duplicateCampaign, duplicateOutcome, isSafePreviewSrc, loadPreview } from './metaCampaignsClient'
import { TEST_LEAD_CONFIRM, sendTestLead, testLeadOutcome } from './metaFormsClient'
import { isAwaitingApproval, refreshBuild, refreshText } from './metaCreateClient'

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const campaignsPage = source('../pages/MetaCampaigns.tsx')
const metaPage = source('../pages/Meta.tsx')
const wizardPage = source('../pages/MetaWizard.tsx')

beforeEach(() => {
  callable.mockReset()
  callable.mockImplementation(async (_name: string, data: unknown) => ({ data: { echo: data } }))
})

describe('isSafePreviewSrc: accepted hosts (AC: https, no credentials, no port, facebook.com / fb.com or subdomain)', () => {
  it.each([
    'https://facebook.com/ads/api/preview_iframe.php?d=1',
    'https://www.facebook.com/ads/api/preview_iframe.php?d=1',
    'https://fb.com/x',
    'https://a.b.c.fb.com/x',
    'https://m.facebook.com',
  ])('accepts %s', src => expect(isSafePreviewSrc(src)).toBe(true))

  it('uppercase scheme and host are normalised by URL and accepted', () => {
    expect(isSafePreviewSrc('HTTPS://WWW.FACEBOOK.COM/x')).toBe(true)
    expect(isSafePreviewSrc('https://Www.FB.Com/x')).toBe(true)
  })

  // Documented behaviour: URL drops the scheme default port, so :443 (and :00443) are accepted. Same real origin.
  it('the default port :443 is normalised away and accepted', () => {
    expect(isSafePreviewSrc('https://www.facebook.com:443/')).toBe(true)
    expect(isSafePreviewSrc('https://www.facebook.com:00443/')).toBe(true)
  })

  // Documented behaviour: URL strips leading/trailing spaces and removes tab/newline anywhere. The browser applies the
  // same rule to the iframe src, so the frame loads exactly the host that was checked.
  it('surrounding whitespace and embedded newlines/tabs are stripped by URL; the checked host is the loaded host', () => {
    expect(isSafePreviewSrc('  https://www.facebook.com/x  ')).toBe(true)
    expect(isSafePreviewSrc('https://www.face\nbook.com/x')).toBe(true)
    expect(isSafePreviewSrc('https://www.face\tbook.com/x')).toBe(true)
    expect(isSafePreviewSrc('https://evil\n.com/x')).toBe(false)
  })

  it('fullwidth / ideographic forms that IDNA maps to facebook.com are the real host and accepted', () => {
    expect(isSafePreviewSrc('https://ｆａｃｅｂｏｏｋ.com/')).toBe(true)
    expect(isSafePreviewSrc('https://www.facebook。com/')).toBe(true)
  })

  it('a very long but valid facebook URL is accepted, a very long evil one is not', () => {
    const query = 'a'.repeat(200_000)
    expect(isSafePreviewSrc(`https://www.facebook.com/x?q=${query}`)).toBe(true)
    expect(isSafePreviewSrc(`https://evil.com/${query}.facebook.com`)).toBe(false)
  })
})

describe('isSafePreviewSrc: rejected', () => {
  it.each([
    ['suffix host', 'https://facebook.com.evil.com/x'],
    ['suffix host fb', 'https://fb.com.evil.com/x'],
    ['prefix host', 'https://evilfacebook.com/x'],
    ['prefix fb', 'https://xfb.com/x'],
    ['percent-encoded dot builds a suffix host', 'https://facebook.com%2eevil.com/x'],
    ['host in query', 'https://evil.com/?h=.facebook.com'],
    ['host in fragment', 'https://evil.com/#.facebook.com'],
    ['host in path', 'https://evil.com/www.facebook.com'],
  ])('lookalike host: %s', (_label, src) => expect(isSafePreviewSrc(src)).toBe(false))

  it('credentials are refused (userinfo trick and plain creds)', () => {
    expect(isSafePreviewSrc('https://facebook.com@evil.com/')).toBe(false)
    expect(isSafePreviewSrc('https://www.facebook.com@evil.com/')).toBe(false)
    expect(isSafePreviewSrc('https://user@www.facebook.com/')).toBe(false)
    expect(isSafePreviewSrc('https://user:pass@www.facebook.com/')).toBe(false)
    expect(isSafePreviewSrc('https://:pass@www.facebook.com/')).toBe(false)
  })

  it('backslash before @ is a path separator for https: host is evil.com', () => {
    expect(isSafePreviewSrc('https://evil.com\\@facebook.com')).toBe(false)
    expect(isSafePreviewSrc('https://evil.com\\@www.facebook.com/x')).toBe(false)
  })

  it('trailing-dot host is refused (fail closed)', () => {
    expect(isSafePreviewSrc('https://www.facebook.com./x')).toBe(false)
    expect(isSafePreviewSrc('https://facebook.com./x')).toBe(false)
  })

  it('IDN / punycode / digit lookalikes are refused', () => {
    expect(isSafePreviewSrc('https://faceb00k.com/')).toBe(false)
    expect(isSafePreviewSrc('https://www.faceb00k.com/')).toBe(false)
    expect(isSafePreviewSrc('https://xn--fcebook-8va.com/')).toBe(false)
    expect(isSafePreviewSrc('https://fаcebook.com/')).toBe(false) // Cyrillic a
    expect(isSafePreviewSrc('https://xn--facebook-abc.com/')).toBe(false)
    expect(isSafePreviewSrc('https://www.xn--fcebook-8va.com/')).toBe(false)
  })

  it('any non-default port is refused (both sides of the default)', () => {
    expect(isSafePreviewSrc('https://www.facebook.com:442/')).toBe(false)
    expect(isSafePreviewSrc('https://www.facebook.com:444/')).toBe(false)
    expect(isSafePreviewSrc('https://www.facebook.com:8443/')).toBe(false)
    expect(isSafePreviewSrc('https://www.facebook.com:0/')).toBe(false)
    expect(isSafePreviewSrc('https://www.facebook.com:99999/')).toBe(false)
  })

  it('non-https schemes are refused', () => {
    expect(isSafePreviewSrc('http://www.facebook.com/x')).toBe(false)
    expect(isSafePreviewSrc('javascript:alert(1)//https://www.facebook.com')).toBe(false)
    expect(isSafePreviewSrc('JavaScript:alert(document.domain)')).toBe(false)
    expect(isSafePreviewSrc('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isSafePreviewSrc('blob:https://www.facebook.com/uuid')).toBe(false)
    expect(isSafePreviewSrc('ftp://www.facebook.com/')).toBe(false)
    expect(isSafePreviewSrc('wss://www.facebook.com/')).toBe(false)
  })

  it('relative and protocol-relative URLs are refused (no base)', () => {
    expect(isSafePreviewSrc('/ads/api/preview_iframe.php')).toBe(false)
    expect(isSafePreviewSrc('ads/preview')).toBe(false)
    expect(isSafePreviewSrc('//www.facebook.com/x')).toBe(false)
    expect(isSafePreviewSrc('www.facebook.com/x')).toBe(false)
  })

  it('IP hosts and empty strings are refused', () => {
    expect(isSafePreviewSrc('https://157.240.1.35/')).toBe(false)
    expect(isSafePreviewSrc('https://[::1]/')).toBe(false)
    expect(isSafePreviewSrc('')).toBe(false)
    expect(isSafePreviewSrc('   ')).toBe(false)
    expect(isSafePreviewSrc('https://')).toBe(false)
  })

  it('non-string input is refused without throwing', () => {
    for (const value of [null, undefined, 0, 443, NaN, true, {}, [], ['https://www.facebook.com/'], new URL('https://www.facebook.com/'), { toString: () => 'https://www.facebook.com/' }]) {
      expect(isSafePreviewSrc(value)).toBe(false)
    }
  })

  it('a very long junk string is refused quickly', () => {
    const started = Date.now()
    expect(isSafePreviewSrc('x'.repeat(1_000_000))).toBe(false)
    expect(Date.now() - started).toBeLessThan(2000)
  })
})

describe('PREVIEW_FORMATS', () => {
  it('has unique ids and non-empty labels, mobile feed first (the default the page opens with)', () => {
    const ids = PREVIEW_FORMATS.map(item => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids[0]).toBe('MOBILE_FEED_STANDARD')
    for (const item of PREVIEW_FORMATS) expect(item.label.trim()).not.toBe('')
    expect(campaignsPage).toContain("format: 'MOBILE_FEED_STANDARD'")
  })
})

describe('loadPreview / duplicateCampaign / sendTestLead / refreshBuild requests', () => {
  it('loadPreview calls metaCampaigns with action preview, ad id and format', async () => {
    await loadPreview('123', 'INSTAGRAM_STANDARD')
    expect(callable).toHaveBeenCalledWith('metaCampaigns', { action: 'preview', adId: '123', format: 'INSTAGRAM_STANDARD' })
  })

  it('loadPreview returns the callable data and propagates a rejection', async () => {
    callable.mockResolvedValueOnce({ data: { src: null } })
    await expect(loadPreview('1', 'MOBILE_FEED_STANDARD')).resolves.toEqual({ src: null })
    callable.mockRejectedValueOnce(new Error('permission-denied'))
    await expect(loadPreview('1', 'MOBILE_FEED_STANDARD')).rejects.toThrow('permission-denied')
  })

  it('duplicateCampaign without confirm sends no confirm key; with confirm sends confirm: true', async () => {
    await duplicateCampaign('42', false)
    expect(callable).toHaveBeenLastCalledWith('metaCampaigns', { action: 'duplicate', campaignId: '42' })
    await duplicateCampaign('42', true)
    expect(callable).toHaveBeenLastCalledWith('metaCampaigns', { action: 'duplicate', campaignId: '42', confirm: true })
  })

  it('duplicateCampaign propagates a server refusal', async () => {
    callable.mockRejectedValueOnce(new Error('A copy is already being made.'))
    await expect(duplicateCampaign('42', true)).rejects.toThrow('already being made')
  })

  it('sendTestLead calls metaAdmin with action testLead and the form id, and propagates errors', async () => {
    await sendTestLead('999')
    expect(callable).toHaveBeenLastCalledWith('metaAdmin', { action: 'testLead', formId: '999' })
    callable.mockRejectedValueOnce(new Error('boom'))
    await expect(sendTestLead('999')).rejects.toThrow('boom')
  })

  it('refreshBuild calls metaCreate with action refresh and the build id, and propagates errors', async () => {
    await refreshBuild('b1')
    expect(callable).toHaveBeenLastCalledWith('metaCreate', { action: 'refresh', buildId: 'b1' })
    callable.mockRejectedValueOnce(new Error('not-found'))
    await expect(refreshBuild('b1')).rejects.toThrow('not-found')
  })
})

const SUCCESS = /duplicated|sent\.|approved|is live/i

describe('duplicateOutcome', () => {
  it('a campaign id gives the success text', () => {
    expect(duplicateOutcome({ campaignId: '120000000000' })).toMatch(/duplicated/i)
  })

  it('a missing, empty or null campaign id never claims success', () => {
    for (const result of [{}, { campaignId: '' }, { campaignId: undefined }, { campaignId: null as unknown as string }]) {
      const text = duplicateOutcome(result)
      expect(text).not.toMatch(SUCCESS)
      expect(text).toMatch(/did not return its id/)
    }
  })

  it('unknown extra fields do not change the verdict', () => {
    expect(duplicateOutcome({ result: 'ok', applied: true } as unknown as { campaignId?: string })).not.toMatch(SUCCESS)
  })
})

describe('testLeadOutcome / TEST_LEAD_CONFIRM', () => {
  it('a lead id gives the success text', () => {
    expect(testLeadOutcome({ leadId: '777' })).toMatch(/Test lead sent/)
  })

  it('a missing, empty or null lead id never claims success', () => {
    for (const result of [{}, { leadId: '' }, { leadId: undefined }, { leadId: null as unknown as string }, { result: 'ok' } as { leadId?: string }]) {
      const text = testLeadOutcome(result)
      expect(text).not.toMatch(/Test lead sent/)
      expect(text).toMatch(/did not return its id/)
    }
  })

  it('the confirm text warns that the lead lands in the CRM and replaces the earlier one', () => {
    expect(TEST_LEAD_CONFIRM).toMatch(/CRM/)
    expect(TEST_LEAD_CONFIRM).toMatch(/replaces/)
  })
})

describe('isAwaitingApproval', () => {
  it('only pending-approval is awaiting', () => {
    expect(isAwaitingApproval('pending-approval')).toBe(true)
    for (const status of ['publishing', 'built', 'published', 'building', 'failed', 'resuming', 'Pending-Approval', ' pending-approval', '', 'unknown', null, undefined, 1, {}]) {
      expect(isAwaitingApproval(status)).toBe(false)
    }
  })
})

describe('refreshText', () => {
  it('published says approved and live', () => expect(refreshText('published')).toMatch(/Approved/))
  it('built says the approval did not go through', () => expect(refreshText('built')).toMatch(/did not go through/))
  it('pending-approval says still waiting', () => expect(refreshText('pending-approval')).toMatch(/Still waiting/))

  it('unknown, case-variant, empty and non-string statuses never claim success', () => {
    for (const status of ['publishing', 'building', 'failed', 'PUBLISHED', 'Published', ' published', 'approved', 'live', '', undefined, null, 0]) {
      const text = refreshText(status as string)
      expect(text).not.toMatch(SUCCESS)
      expect(text).toBe('Nothing to check for this build.')
    }
  })
})

describe('page wiring (source checks)', () => {
  const iframeLine = campaignsPage.split('\n').find(line => line.includes('<iframe')) ?? ''

  it('MetaCampaigns has exactly one iframe and it is gated on isSafePreviewSrc(preview.src)', () => {
    expect(campaignsPage.match(/<iframe/g)?.length).toBe(1)
    expect(iframeLine).toMatch(/isSafePreviewSrc\(preview\.src\)\s*&&\s*<iframe/)
    expect(iframeLine).toMatch(/src=\{preview\.src\}/)
  })

  it('the iframe has sandbox and referrerPolicy, and no allow-top-navigation / allow-popups-to-escape-sandbox', () => {
    expect(iframeLine).toMatch(/sandbox="[^"]*"/)
    expect(iframeLine).toMatch(/referrerPolicy="no-referrer"/)
    expect(iframeLine).not.toMatch(/allow-top-navigation|allow-popups-to-escape-sandbox|allow-modals/)
  })

  it('a stale preview response is ignored: effect keyed on ad + format with a cleanup flag guarding both branches', () => {
    expect(campaignsPage).toMatch(/\}, \[previewAd, previewFormat\]\)/)
    expect(campaignsPage).toMatch(/return \(\) => \{ current = false \}/)
    expect(campaignsPage).toMatch(/\.then\(result => \{ if \(current\)/)
    expect(campaignsPage).toMatch(/\.catch\(error => \{ if \(current\)/)
  })

  it('switching format clears the old src so the old frame is not shown under the new format', () => {
    expect(campaignsPage).toMatch(/format: item\.id, src: undefined/)
  })

  it('re-clicking the selected preview format does not leave the modal stuck loading', () => {
    const formatButton = campaignsPage.split('\n').find(line => line.includes('PREVIEW_FORMATS.map')) ?? ''
    const onClick = formatButton.match(/onClick=\{(.*?)\}>\{item\.label\}/)?.[1] ?? ''
    const guardedDisabled = /disabled=\{[^}]*preview\.format === item\.id/.test(formatButton)
    const guardedHandler = /preview\.format (!==|===) item\.id|open\.format (!==|===) item\.id/.test(onClick)
    expect(guardedDisabled || guardedHandler).toBe(true)
  })

  it('the Duplicate and Preview row buttons are disabled while busy, and review/confirm guard on busy', () => {
    expect(campaignsPage).toMatch(/disabled=\{busy\} aria-label=\{`Duplicate /)
    expect(campaignsPage).toMatch(/disabled=\{busy\} aria-label=\{`Preview /)
    expect(campaignsPage).toMatch(/const review = async[^\n]*\n\s*if \(busy\) return/)
    expect(campaignsPage).toMatch(/if \(!pending \|\| busy\) return/)
  })

  it('duplicate goes through review (no-confirm call first) and never calls duplicateCampaign with true directly', () => {
    expect(campaignsPage).toMatch(/run: go => duplicateCampaign\(row\.node\.id, go\)/)
    expect(campaignsPage).not.toMatch(/duplicateCampaign\([^)]*,\s*true\)/)
  })

  it('Send test lead: TEST_LEAD_CONFIRM is shown in a ConfirmDialog before sendTestLead, and it is the only call site', () => {
    expect(metaPage).toMatch(/const testLead = \(form: MetaForm\) => \{\s*\n\s*setBusy\(true\)\s*\n\s*sendTestLead\(form\.id\)/)
    expect(metaPage).toMatch(/onClick=\{\(\) => setAsk\(\{ kind: 'test', form \}\)\}/)
    expect(metaPage).toMatch(/\{ask\.kind === 'test' \? TEST_LEAD_CONFIRM/)
    expect(metaPage).not.toContain('window.confirm')
    expect(metaPage.match(/sendTestLead\(/g)?.length).toBe(1)
    expect(metaPage).toMatch(/\.then\(result => notify\(testLeadOutcome\(result\)\)\)/)
    expect(metaPage).toMatch(/\.finally\(\(\) => setBusy\(false\)\)/)
  })

  it('Send test lead button is disabled while busy and shown only for active forms', () => {
    expect(metaPage).toMatch(/form\.status === 'ACTIVE' && <button className="btn" disabled=\{busy\} aria-label=\{`Send test lead/)
  })

  it('Check status is guarded on busy, disabled while busy, and maps the result through refreshText', () => {
    expect(wizardPage).toMatch(/const checkStatus = async \(item: BuildDoc\) => \{\s*\n\s*if \(busy\) return/)
    expect(wizardPage).toMatch(/disabled=\{busy\} onClick=\{\(\) => void checkStatus\(item\)\}/)
    expect(wizardPage).toMatch(/refreshText\(status\)/)
    expect(wizardPage).toMatch(/\.finally|finally \{\s*\n\s*setBusy\(false\)/)
  })

  it('no dangerouslySetInnerHTML in the three pages', () => {
    for (const page of [campaignsPage, metaPage, wizardPage]) expect(page).not.toContain('dangerouslySetInnerHTML')
  })
})
