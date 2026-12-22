import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PAGE_LABELS, ROLES, type PageId, type Role } from './auth/roles'
import { resolveLegacyPage, settingsTabsFor, tabsFor } from './nav'

const APP = fileURLToPath(new URL('..', import.meta.url))
const SRC = join(APP, 'src')
const read = (...parts: string[]) => readFileSync(join(...parts), 'utf8')
const MOBILE_FILES = ['mobile-shell.css', 'mobile-record.css', 'mobile-admin.css']
const PHONE_OR_TOUCH = '(max-width:600px),(pointer:coarse)'
const PHONE = '(max-width:600px)'

type Rule = { file: string; media: string | null; selector: string; declarations: Record<string, string> }

// Minimal CSS walker: enough for the flat, minified style used in this repo (no nested rules besides @media/@supports).
function parseCss(css: string, file: string): Rule[] {
  const rules: Rule[] = []
  const walk = (text: string, media: string | null) => {
    let index = 0
    while (index < text.length) {
      const open = text.indexOf('{', index)
      if (open < 0) break
      const prelude = text.slice(index, open).trim()
      let depth = 1
      let close = open + 1
      while (depth && close < text.length) {
        if (text[close] === '{') depth++
        else if (text[close] === '}') depth--
        close++
      }
      const inner = text.slice(open + 1, close - 1)
      if (prelude.startsWith('@media')) walk(inner, [media, prelude.slice(6).replace(/\s+/g, '')].filter(Boolean).join(' && '))
      else if (prelude.startsWith('@supports')) walk(inner, media)
      else {
        const declarations: Record<string, string> = {}
        for (const part of inner.split(';')) {
          const colon = part.indexOf(':')
          if (colon > 0) declarations[part.slice(0, colon).trim()] = part.slice(colon + 1).trim()
        }
        rules.push({ file, media, selector: prelude.replace(/\s+/g, ' '), declarations })
      }
      index = close
    }
  }
  walk(css.replace(/\/\*[\s\S]*?\*\//g, ''), null)
  return rules
}

const mobileRules = MOBILE_FILES.flatMap(name => parseCss(read(SRC, 'styles', name), name))
const baseRules = parseCss(read(SRC, 'styles.css'), 'styles.css')
const selectors = (rule: Rule) => rule.selector.split(',').map(item => item.trim())
const px = (value: string | undefined) => value === 'var(--fs-input)' ? 16 : (value && /^\d+(\.\d+)?px$/.test(value) ? Number.parseFloat(value) : Number.NaN)
const inMedia = (media: string) => mobileRules.filter(rule => rule.media === media)
const find = (media: string | null, selector: string) => mobileRules.filter(rule => rule.media === media && selectors(rule).includes(selector))
const declared = (media: string | null, selector: string, property: string) => find(media, selector).map(rule => rule.declarations[property]).filter(Boolean)

// [ids, classes/attributes/pseudo-classes, elements] of the last selector in a list item.
function specificity(selector: string): [number, number, number] {
  const cleaned = selector.replace(/::[\w-]+/g, ' ')
  const ids = (cleaned.match(/#[\w-]+/g) ?? []).length
  const classes = (cleaned.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+(\([^)]*\))?/g) ?? []).length
  const elements = (cleaned.replace(/\[[^\]]*\]|\([^)]*\)/g, '').match(/(^|[\s>+~])([a-z][\w-]*)/gi) ?? []).length
  return [ids, classes, elements]
}
const beats = (a: number[], b: number[]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
const targetsControl = (selector: string) => /(^|[\s>+~])(input|select|textarea)(\[[^\]]*\]|:[\w-]+)*$/.test(selector.trim())

describe('viewport (A1)', () => {
  const content = /<meta name="viewport" content="([^"]+)"/.exec(read(APP, 'index.html'))?.[1] ?? ''
  const tokens = content.split(',').map(item => item.trim())

  it('has device width, viewport-fit=cover and interactive-widget=resizes-content', () => {
    expect(tokens).toEqual(expect.arrayContaining(['width=device-width', 'initial-scale=1', 'viewport-fit=cover', 'interactive-widget=resizes-content']))
  })

  it('does not block pinch zoom', () => {
    expect(content).not.toMatch(/maximum-scale|user-scalable/)
  })
})

describe('stylesheet order (A1)', () => {
  it('main.tsx imports styles.css before the three mobile files, in order', () => {
    const main = read(SRC, 'main.tsx')
    const positions = ['./styles.css', ...MOBILE_FILES.map(name => `./styles/${name}`)].map(path => main.indexOf(`import '${path}'`))
    expect(positions.every(position => position >= 0), String(positions)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
  })

  it.each(MOBILE_FILES)('%s exists', name => {
    expect(existsSync(join(SRC, 'styles', name))).toBe(true)
  })
})

describe('touch sizing in the phone-or-touch block (A1)', () => {
  it.each(['input', 'select', 'textarea'])('%s gets font-size >= 16px', element => {
    const sizes = declared(PHONE_OR_TOUCH, element, 'font-size').map(px)
    expect(sizes.length).toBeGreaterThan(0)
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(16)
  })

  it('.btn gets min-height >= 44px', () => {
    expect(px(declared(PHONE_OR_TOUCH, '.btn', 'min-height')[0])).toBeGreaterThanOrEqual(44)
  })

  it('.ico gets min-height and min-width >= 44px', () => {
    expect(px(declared(PHONE_OR_TOUCH, '.ico', 'min-height')[0])).toBeGreaterThanOrEqual(44)
    expect(px(declared(PHONE_OR_TOUCH, '.ico', 'min-width')[0])).toBeGreaterThanOrEqual(44)
  })

  it('no mobile rule shrinks a form control below 16px', () => {
    const shrinking = mobileRules.filter(rule => selectors(rule).some(targetsControl) && px(rule.declarations['font-size']) < 16)
    expect(shrinking.map(rule => `${rule.file}: ${rule.selector}`)).toEqual([])
  })

  // The 16px rule must win the cascade on touch: a more specific base rule that resets the font (e.g. `.composer textarea{font:inherit}`)
  // brings iOS focus zoom back unless the mobile block repeats that exact selector, which then wins by loading later.
  it('every base rule that resets a control font is overridden with 16px in the phone-or-touch block', () => {
    const covered = new Set(inMedia(PHONE_OR_TOUCH).filter(rule => px(rule.declarations['font-size']) >= 16).flatMap(selectors))
    const offenders = baseRules
      .filter(rule => rule.declarations.font !== undefined || (rule.declarations['font-size'] !== undefined && !(px(rule.declarations['font-size']) >= 16)))
      .flatMap(rule => selectors(rule).filter(selector => targetsControl(selector) && beats(specificity(selector), [0, 0, 1]) > 0 && !covered.has(selector)))
    expect(offenders).toEqual([])
  })
})

describe('desktop safety: rules outside phone/touch media queries (A1-C5)', () => {
  const isPhoneOrTouch = (media: string | null) => media !== null && /max-width|pointer/.test(media)
  const outside = mobileRules.filter(rule => !isPhoneOrTouch(rule.media)).map(rule => `${rule.file}${rule.media ? ` @media${rule.media}` : ''}: ${rule.selector}`)

  // Reviewed list. .rc-* only renders when App's `phone` flag is true (asserted below).
  const REVIEWED = [
    'mobile-shell.css: .tabbar',
    'mobile-shell.css: .rc-list',
    'mobile-shell.css: .rc',
    'mobile-shell.css: .rc-h',
    'mobile-shell.css: .rc-h b',
    'mobile-shell.css: .rc-p',
    'mobile-shell.css: .rc-m',
    'mobile-record.css: .lead-actions',
    'mobile-record.css: .det>summary',
    'mobile-record.css: .det>summary::-webkit-details-marker',
    'mobile-record.css: .det>summary h3',
    'mobile-record.css @media(min-width:601px): .det>summary',
    'mobile-admin.css: .fun .fun-w',
  ]

  it('only reviewed rules apply outside phone/touch media queries', () => {
    expect(outside).toEqual(REVIEWED)
  })

  it('documented base rules have the documented values', () => {
    expect(declared(null, '.fun .fun-w', 'width')).toEqual(['150px'])
    expect(declared(null, '.lead-actions', 'display')).toEqual(['contents'])
    expect(declared(null, '.tabbar', 'display')).toEqual(['none'])
    expect(find(null, '.det>summary')[0].declarations).toMatchObject({ 'list-style': 'none' })
  })

  // Desktop must look as before: the base h3 margin the Details heading lost by moving into <summary>.
  it('.det>summary h3 restores the desktop panel heading margin', () => {
    const panelHeading = baseRules.find(rule => selectors(rule).includes('.panel h3'))
    expect(declared(null, '.det>summary h3', 'margin')).toEqual([panelHeading?.declarations.margin])
  })

  it('record cards only render on phones', () => {
    expect(read(SRC, 'App.tsx')).toMatch(/\)\s*:\s*phone\s*\?\s*\(\s*<ul className="rc-list">/)
  })
})

describe('shell layout rules (A2/B2/C5)', () => {
  it('.app.in-record hides the tab bar on phones', () => {
    expect(declared(PHONE, '.app.in-record .tabbar', 'display')).toEqual(['none'])
  })

  it('the tab bar shows on phones and each item is >= 44px tall', () => {
    expect(declared(PHONE, '.tabbar', 'display')).toContain('flex')
    expect(px(declared(PHONE, '.tabbar>a', 'min-height')[0])).toBeGreaterThanOrEqual(44)
    expect(px(declared(PHONE, '.tabbar>button', 'min-height')[0])).toBeGreaterThanOrEqual(44)
  })

  it('.side is hidden on phones and .side.open shows the sheet', () => {
    expect(declared(PHONE, '.side', 'display')).toEqual(['none'])
    expect(declared(PHONE, '.side.open', 'display')).toEqual(['flex'])
    expect(declared(PHONE, '.side', 'inset')[0]).toContain('var(--tabbar-h)')
  })

  it('.lead-actions is a fixed bar at bottom:0 on phones', () => {
    expect(find(PHONE, '.lead-actions')[0].declarations).toMatchObject({ position: 'fixed', bottom: '0', display: 'flex' })
  })

  it.each(['.sync-pill', '.sync-toast'])('%s is offset by var(--tabbar-h...) on phones', selector => {
    expect(declared(PHONE, selector, 'bottom')[0]).toMatch(/var\(--tabbar-h[,)]/)
  })

  it('--tabbar-h is defined for phones', () => {
    expect(declared(PHONE, ':root', '--tabbar-h')).toEqual(['56px'])
  })

  it('every phone-only rule sits in a recognised breakpoint', () => {
    const media = [...new Set(mobileRules.map(rule => rule.media).filter((item): item is string => item !== null))]
    expect(media.filter(item => ![PHONE, PHONE_OR_TOUCH, '(max-width:900px)', '(max-width:1100px)', '(min-width:601px)'].includes(item))).toEqual([])
    expect(inMedia(PHONE).length).toBeGreaterThan(0)
  })
})

describe('tab bar selection (A2)', () => {
  const app = read(SRC, 'App.tsx')
  const navBlock = /const NAV:[^=]*=\s*\[([\s\S]*?)\n\]/.exec(app)?.[1] ?? ''
  const navIds = [...navBlock.matchAll(/id: '([^']+)'/g)].map(match => match[1])
  const custom = (home: PageId, view: PageId[]): Role => ({ id: 'custom', label: 'Custom', person: '', email: '', description: '', home, view: [home, ...view], create: [] })
  const builtIn = (id: string) => ROLES.find(item => item.id === id) as Role
  const labels = (role: Role) => ['Home', ...tabsFor(role).slice(1).map(id => PAGE_LABELS[id]), 'More']
  const PRIORITY: PageId[] = ['leads', 'visits', 'tasks', 'deals', 'payments', 'inventory', 'dashboard', 'my-hr', 'hr-attendance', 'hr-payroll']

  it('puts the role home first', () => {
    for (const role of ROLES) expect(tabsFor(role)[0]).toBe(role.home)
  })

  it('follows the priority order leads, visits, tasks, deals, payments, inventory, dashboard, my-hr, hr-attendance, hr-payroll', () => {
    expect(tabsFor(custom('my-day', PRIORITY))).toEqual(['my-day', 'leads', 'visits', 'tasks'])
    expect(tabsFor(custom('my-day', ['dashboard', 'inventory', 'payments', 'deals']))).toEqual(['my-day', 'deals', 'payments', 'inventory'])
    expect(tabsFor(custom('my-day', ['dashboard', 'team', 'settings']))).toEqual(['my-day', 'dashboard', 'my-hr'])
    expect(tabsFor(custom('my-day', ['hr-payroll', 'hr-attendance']))).toEqual(['my-day', 'my-hr', 'hr-attendance', 'hr-payroll'])
  })

  it('takes at most three pages after home and ignores non-priority pages', () => {
    // my-hr is always viewable, so even a role with no priority page gets it.
    expect(tabsFor(custom('admin-console', ['team', 'settings', 'templates', 'lead-statuses', 'rates']))).toEqual(['admin-console', 'my-hr'])
    expect(tabsFor(custom('my-day', PRIORITY))).toHaveLength(4)
  })

  it('skips pages the role cannot view', () => {
    expect(tabsFor(custom('my-day', ['tasks', 'inventory']))).toEqual(['my-day', 'tasks', 'inventory', 'my-hr'])
    expect(tabsFor(custom('my-day', ['tasks', 'hr-payroll']))).toEqual(['my-day', 'tasks', 'my-hr', 'hr-payroll'])
  })

  it('Sales Executive gets Home, Leads, Site Visits, Tasks, More', () => {
    expect(labels(builtIn('executive'))).toEqual(['Home', 'Leads', 'Site Visits', 'Tasks', 'More'])
  })

  it('a role that can view only leads besides home gets Home, Leads, My HR, More', () => {
    expect(labels(custom('my-day', ['leads']))).toEqual(['Home', 'Leads', 'My HR', 'More'])
  })

  it('a role whose home is a priority page does not get it twice', () => {
    expect(tabsFor(custom('leads', []))).toEqual(['leads', 'my-hr'])
    expect(tabsFor(custom('my-hr', ['leads']))).toEqual(['my-hr', 'leads'])
    expect(tabsFor(builtIn('manager'))).toEqual(['dashboard', 'leads', 'visits', 'tasks'])
  })

  it('built-in roles get their expected tabs', () => {
    expect(labels(builtIn('admin'))).toEqual(['Home', 'Leads', 'Site Visits', 'Tasks', 'More'])
    expect(labels(builtIn('accounts'))).toEqual(['Home', 'Deals', 'Collections', 'Inventory', 'More'])
    expect(tabsFor(builtIn('hr'))).toEqual(['hr-attendance', 'my-hr', 'hr-payroll'])
    expect(labels(builtIn('hr'))).toEqual(['Home', 'My HR', 'Payroll', 'More'])
  })

  // App looks tabs up in NAV with a non-null assertion, so every page tabsFor can return must have an entry.
  it('every page tabsFor can return has a NAV entry', () => {
    // gre-desk never mounts App: main.tsx routes that role to GreDeskApp, so its home needs no NAV entry.
    const reachable = new Set([...ROLES.filter(role => role.id !== 'gre-desk').map(role => role.home), ...PRIORITY])
    for (const id of reachable) expect(navIds, id).toContain(id)
  })

  it('main.tsx routes the gre-desk role to GreDeskApp before App', () => {
    const main = read(SRC, 'main.tsx')
    expect(main).toMatch(/import\('\.\/gre\/GreDeskApp'\)/)
    const desk = main.indexOf("if (role === 'desk') return")
    expect(desk).toBeGreaterThan(-1)
    expect(main.indexOf('<GreDeskApp', desk)).toBeGreaterThan(desk)
    expect(main.indexOf('<App ', desk)).toBeGreaterThan(main.indexOf('<GreDeskApp', desk))
  })

  it('App renders tabsFor with home labelled Home and More last', () => {
    expect(app).toContain('tabsFor(role)')
    const bar = /<nav className="tabbar">([\s\S]*?)<\/nav>/.exec(app)?.[1] ?? ''
    expect(bar).toContain("{ ...homeNav, label: 'Home' }")
    expect(bar.trim().split('\n').pop()).toMatch(/<button[^>]*>.*More<\/button>/)
  })
})

describe('decisions (user)', () => {
  it('tap-to-call is on hold: App.tsx has no tel: link', () => {
    const app = read(SRC, 'App.tsx')
    expect(app).not.toContain('tel:')
    expect(app).not.toMatch(/\btelNumber\b/)
  })

  it("RecordWorkspace's Call is a tel: link, except for a role whose numbers are hidden", () => {
    expect(read(SRC, 'crm', 'RecordWorkspace.tsx')).toMatch(/: masked \? <Button title=[^\n]*?>Call<\/Button> : <a className="btn" href=\{'tel:' \+ tel\} title=\{'Call ' \+ shown\} onClick=\{startCall\}><Phone size=\{14\} \/>Call<\/a>/)
  })

  it('the Login username input does not auto-capitalise', () => {
    const login = read(SRC, 'auth', 'Login.tsx')
    const input = /<span>Username or email<\/span>(<input[^>]*>)/.exec(login)?.[1] ?? ''
    expect(input).toContain('autoCapitalize="none"')
  })
})

describe('More menu and sidebar dropdown (#8, #1-3)', () => {
  const app = read(SRC, 'App.tsx')

  it('the More menu closes on every navigation, not only on link clicks', () => {
    expect(app).toMatch(/useEffect\(\(\) => \{ setNavOpen\(false\);[^}]*\}, \[hash\]\)/)
    expect(app).toContain('<nav onClick={() => setNavOpen(false)}>')
  })

  it('the workspace header is an accessible dropdown with profile, settings and sign out', () => {
    expect(app).toMatch(/<button type="button" className="ws" aria-haspopup="menu" aria-expanded=\{wsOpen\}/)
    expect(app).toContain('role="menu"')
    expect(app).toContain("go('my-hr')")
    expect(app).toContain("canView(role, 'settings') && <button")
    expect(app).toContain("event.key === 'Escape'")
  })
})

describe('one Settings entry with tabs (#35)', () => {
  const app = read(SRC, 'App.tsx')

  it('legacy page ids open the matching tab and keep the rest of the hash', () => {
    expect(resolveLegacyPage('templates')).toBe('settings/templates')
    expect(resolveLegacyPage('lead-statuses')).toBe('settings/statuses')
    expect(resolveLegacyPage('rates')).toBe('settings/rates')
    expect(resolveLegacyPage('crm-settings/permissions')).toBe('settings/crm/permissions')
    expect(resolveLegacyPage('admin-console')).toBe('settings/users')
    expect(resolveLegacyPage('leads/L1')).toBe('leads/L1')
    expect(resolveLegacyPage('settings/templates')).toBe('settings/templates')
  })

  it('tabs follow the page permissions each tab always had', () => {
    expect(settingsTabsFor(ROLES.find(item => item.id === 'admin') as Role).map(tab => tab.id)).toEqual(['users', 'statuses', 'templates', 'rates', 'crm', 'appearance', 'activity', 'data'])
    expect(settingsTabsFor(ROLES.find(item => item.id === 'manager') as Role).map(tab => tab.id)).toEqual(['statuses', 'templates'])
    expect(settingsTabsFor(ROLES.find(item => item.id === 'executive') as Role).map(tab => tab.id)).toEqual(['templates'])
    expect(settingsTabsFor(ROLES.find(item => item.id === 'hr') as Role)).toEqual([])
  })

  it('the sidebar lists Settings once and no longer lists its tab pages', () => {
    expect(app).toContain("NAV.filter(n => n.id === 'settings')")
    expect(app).not.toMatch(/navItems\(\[[^\]]*'(templates|lead-statuses|rates|crm-settings)'/)
  })

  it('the route guard for settings checks the tabs, not a bare page', () => {
    expect(app).toContain("settingsTabs.length > 0")
  })
})
