import { createElement, useContext, useState } from 'react'
import { logAudit } from '../auth/activityLog'
import { Button } from '../ui/Button'
import { CrmContext } from './context'
import { useCrmSettings } from './crmSettings'

// Digits of other scripts as 0-9. Each script's ten digits run in order from its zero.
const ascii = (text: string) => text.replace(/\p{Nd}/gu, digit => {
  const code = digit.codePointAt(0)!
  let zero = code
  while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero -= 1
  return String((code - zero) % 10)
})

// A screen control only: the full number is still in the data the browser holds.
export const maskPhone = (value: unknown): string => {
  const text = String(value ?? '')
  const digits = ascii(text).replace(/\D/g, '').slice(-10)
  if (!digits) return text
  return digits.length < 6 ? 'x'.repeat(digits.length) : digits.slice(0, 2) + 'x'.repeat(digits.length - 4) + digits.slice(-2)
}

// Admin is never masked.
export const isPhoneMasked = (maskedRoles: readonly string[], roleId: string) => roleId !== 'admin' && maskedRoles.includes(roleId)

export function usePhoneMasked(): boolean {
  const { security } = useCrmSettings()
  const crm = useContext(CrmContext)
  return crm ? isPhoneMasked(security.maskedRoles, crm.role.id) : false
}

// A record's own numbers inside free text. `restore` applies an edit of the hidden text to the real text, so what is saved or sent is never the mask.
export function ownNumbers(masked: boolean, ...numbers: unknown[]) {
  // One field can hold several numbers.
  const own = numbers.flatMap(value => ascii(String(value ?? '')).split(/[,/;|&]|\bor\b|\band\b/i)).map(part => part.replace(/\D/g, '').slice(-10)).filter(digits => digits.length >= 6)
  const found = masked && own.length ? new RegExp(`(?:\\+\\d{1,3}[\\s().-]*)?(?:${own.map(digits => [...digits].join('[\\s().-]*')).join('|')})`, 'g') : null
  const hide = (text: string) => (found ? text.replace(found, match => maskPhone(match)) : text)
  const originals = (text: string) => (found && text.match(found)) || []
  return {
    hide,
    // Two different numbers that look the same once masked: the text must not be edited before Reveal.
    locked: (text: string) => originals(text).some((one, _, all) => all.some(other => maskPhone(other) === maskPhone(one) && other.replace(/\D/g, '').slice(-10) !== one.replace(/\D/g, '').slice(-10))),
    restore: (shown: string, real: string) => {
      if (!found) return shown
      let added = 0
      const tokens = [...real.matchAll(found)].map(match => {
        const at = match.index + added
        const mask = maskPhone(match[0])
        added += mask.length - match[0].length
        return { at, end: at + mask.length, grow: match[0].length - mask.length }
      })
      const old = hide(real)
      const most = Math.min(old.length, shown.length)
      let start = 0
      while (start < most && old[start] === shown[start]) start += 1
      let same = 0
      while (same < most - start && old[old.length - 1 - same] === shown[shown.length - 1 - same]) same += 1
      let end = old.length - same
      // An edit that cuts into a mask replaces the whole number.
      for (const token of tokens) {
        if (token.at < start && start < token.end) start = token.at
        if (token.at < end && end < token.end) end = token.end
      }
      // A mask typed or pasted by the edit stands for its number.
      const inserted = originals(real).reduce((text, original) => text.split(maskPhone(original)).join(original), shown.slice(start, shown.length - (old.length - end)))
      const inReal = (at: number) => tokens.reduce((sum, token) => (token.end <= at ? sum + token.grow : sum), at)
      return real.slice(0, inReal(start)) + inserted + real.slice(inReal(end))
    },
  }
}

// Phone numbers inside a name or title (a lead with no profile name is named by its number). The stored text is never changed.
const NUMBER_RUN = /\+?\p{Nd}(?:[\s().-]?\p{Nd}){9,14}/gu
export const maskName = (masked: boolean, value: unknown): string => {
  const text = String(value ?? '')
  return masked ? text.replace(NUMBER_RUN, run => maskPhone(run)) : text
}
export function useMaskName() {
  const masked = usePhoneMasked()
  return (value: unknown) => maskName(masked, value)
}
export function NameText({ value }: { value: unknown }) {
  return maskName(usePhoneMasked(), value)
}

export const logReveal = (record: string) => logAudit('pii_view', record)

// revealFor names the record in the audit log; without it (lists) there is no Reveal.
export function PhoneText({ value, revealFor }: { value: unknown; revealFor?: string }) {
  const masked = usePhoneMasked()
  const [shown, setShown] = useState(false)
  if (!masked || shown) return String(value ?? '')
  return createElement('span', null, maskPhone(value), revealFor && createElement(Button, { size: 'sm', onClick: () => { setShown(true); logReveal(revealFor) }, children: 'Reveal' }))
}
