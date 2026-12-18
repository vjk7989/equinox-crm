import { describe, expect, it } from 'vitest'
import { DEFAULT_TEMPLATES, SAMPLE_CONTEXT, blankContext, leadContext, renderTemplate } from './templates'
import { digitsOnly, findDuplicatePhone, isBlank, phoneProblem } from './recordConfig'

// A2: nothing like "undefined"/"null"/"NaN" ever reaches a message; phones are digits with the admin length; duplicates warn.
const JUNK = /undefined|null|NaN/

describe('A2 renderTemplate never prints junk', () => {
  const lead = (extra: Record<string, unknown>) => leadContext({ name: 'Asha Rao', phone: '9845012345', project: 'Sterlitee Regal Park', exec: 'Ravi', ...extra }, [])

  it.each([
    ['undefined text', { config: 'undefined', city: 'undefined', budget: 'undefined' }],
    ['null text', { config: 'null', city: 'null', budget: 'null' }],
    ['real null', { config: null, city: null, budget: null }],
    ['missing', {}],
    ['NaN budget', { budget: NaN }],
    ['text budget', { budget: 'abc' }],
  ])('%s: every default template renders clean', (_label, extra) => {
    const context = lead(extra)
    for (const template of DEFAULT_TEMPLATES) {
      expect(renderTemplate(template.body, context)).not.toMatch(JUNK)
      if (template.subject) expect(renderTemplate(template.subject, context)).not.toMatch(JUNK)
    }
  })

  it('every placeholder with a blank context leaves no junk and no {{ }} for known keys', () => {
    const text = '{{name}} {{first_name}} {{phone}} {{project}} {{config}} {{budget}} {{executive}} {{city}} {{site_visit_date}} {{unit}} {{value}}'
    const out = renderTemplate(text, blankContext({}))
    expect(out).not.toMatch(JUNK)
    expect(out).toBe('')
  })

  it('leadContext name/phone/project/exec given as the text "undefined" are blank, not printed', () => {
    const context = leadContext({ name: 'undefined', phone: 'null', project: 'undefined', exec: 'null' }, [])
    expect(renderTemplate('Hi {{name}}, {{project}} - {{executive}} {{phone}}', context)).not.toMatch(JUNK)
  })

  it('leadContext with entirely missing fields', () => {
    const context = leadContext({}, [])
    expect(renderTemplate('Hi {{name}}, {{project}} - {{executive}} {{phone}}', context)).not.toMatch(JUNK)
  })

  it('unknown placeholders are left as written', () => {
    expect(renderTemplate('Hi {{nope}}', SAMPLE_CONTEXT)).toBe('Hi {{nope}}')
  })
})

describe('A2 empty placeholder tidies spacing', () => {
  const empty = blankContext({ name: 'Asha Rao', project: 'Regal Park' })

  it('collapses the double space left behind', () => {
    expect(renderTemplate('Homes in {{config}} layouts at {{project}}', empty)).toBe('Homes in layouts at Regal Park')
  })

  it.each([',', '.', ';', ':', '!', '?'])('drops the space before "%s"', mark => {
    expect(renderTemplate(`Hi {{name}}, budget {{budget}}${mark} Thanks`, empty)).toBe(`Hi Asha Rao, budget${mark} Thanks`)
  })

  it('keeps line breaks and strips trailing spaces on a line', () => {
    expect(renderTemplate('Dear {{name}},\nCity: {{city}}\nRegards', empty)).toBe('Dear Asha Rao,\nCity:\nRegards')
  })

  it('placeholder at the very start or end leaves no stray spaces', () => {
    expect(renderTemplate('{{config}} home at {{project}} {{city}}', empty)).toBe('home at Regal Park')
  })

  it('text without empty placeholders is left untouched (author spacing preserved)', () => {
    expect(renderTemplate('Hi  {{name}} ,ok', empty)).toBe('Hi  Asha Rao ,ok')
  })

  it('zero budget is treated as empty, not "₹0"', () => {
    const out = renderTemplate('Budget {{budget}}.', blankContext({ budget: 0 }))
    expect(out).toBe('Budget.')
  })
})

describe('A2 phone: digits only, length from settings', () => {
  it.each([
    ['+91 98450-12345', 10, '9198450123'],
    ['98450 12345', 10, '9845012345'],
    ['abc', 10, ''],
    ['', 10, ''],
    ['123456789012345678', 15, '123456789012345'],
    ['0098450', 7, '0098450'],
  ])('digitsOnly(%j, %d) -> %j', (value, length, expected) => expect(digitsOnly(value, length)).toBe(expected))

  it.each([
    ['', 10, ''],
    ['9845012345', 10, ''],
    ['984501234', 10, 'Phone must be 10 digits'],
    ['98450123456', 10, 'Phone must be 10 digits'],
    ['98450 1234', 10, 'Phone must be 10 digits'],
    ['1234567', 7, ''],
    ['123456', 7, 'Phone must be 7 digits'],
    ['123456789012345', 15, ''],
  ])('phoneProblem(%j, %d) -> %j', (value, length, expected) => expect(phoneProblem(value, length)).toBe(expected))
})

describe('A2 duplicate phone warning', () => {
  const leads = [
    { id: 'L1', name: 'Asha', phone: '9845012345' },
    { id: 'L2', name: 'Bala', phone: '+91 98450 99999' },
    { id: 'L3', name: 'Chitra', phone: '08041234567' },
    { id: 'L4', name: 'Dev', phone: undefined },
  ]

  it('finds an exact digit match', () => expect(findDuplicatePhone('9845012345', leads)?.id).toBe('L1'))

  it('ignores the lead itself', () => expect(findDuplicatePhone('9845012345', leads, 'L1')).toBeUndefined())

  it('empty phone never matches (not even leads without a phone)', () => expect(findDuplicatePhone('', leads)).toBeUndefined())

  it('matches a stored +91 number by its last 10 digits', () => expect(findDuplicatePhone('9845099999', leads)?.id).toBe('L2'))

  it('matches a stored 0-prefixed number by its last 10 digits', () => expect(findDuplicatePhone('8041234567', leads)?.id).toBe('L3'))

  it('a typed +91 number matches a stored 10-digit one', () => expect(findDuplicatePhone('919845012345', leads)?.id).toBe('L1'))

  it('a different number does not match', () => expect(findDuplicatePhone('9845000000', leads)).toBeUndefined())
})

describe('A2 isBlank', () => {
  it.each([[undefined, true], [null, true], ['', true], ['undefined', true], ['null', true], [0, false], ['0', false], [' ', false], ['Hosur', false], [false, false]])('%j -> %s', (value, expected) => {
    expect(isBlank(value)).toBe(expected)
  })
})
