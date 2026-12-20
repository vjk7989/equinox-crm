import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react'
import './controls.css'

type ButtonVariant = 'default' | 'primary' | 'danger' | 'link'

type ButtonOwnProps = {
  variant?: ButtonVariant
  size?: 'md' | 'sm'
  icon?: ReactNode
  busy?: boolean
  busyLabel?: string
  wide?: boolean
  children: ReactNode
}
export type ButtonProps = ButtonOwnProps & (
  | (Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof ButtonOwnProps> & { href?: undefined })
  | (Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof ButtonOwnProps> & { href: string })
)

// React 18 only warns about javascript: URLs, so refuse them here.
const UNSAFE_HREF = /^\s*javascript:/i

const VARIANT_CLASS: Record<ButtonVariant, string> = { default: '', primary: ' pri', danger: ' pri danger', link: ' ds-link' }

export function Button(props: ButtonProps) {
  const { variant = 'default', size = 'md', icon, busy = false, busyLabel = 'Saving…', wide = false, children, className: extra, ...rest } = props
  const className = (extra ? extra + ' ' : '') + 'btn ds-btn' + VARIANT_CLASS[variant] + (size === 'sm' ? ' ds-sm' : '') + (wide ? ' wide' : '') + (busy ? ' is-busy' : '')
  // The label stays in the layout (hidden) while busy so the button keeps its width.
  const content = (
    <>
      {icon}
      <span className="ds-btn-label">{children}</span>
      {busy && <span className="ds-btn-busy">{busyLabel}</span>}
    </>
  )
  if ('href' in rest && rest.href !== undefined) {
    const { href, ...anchor } = rest as AnchorHTMLAttributes<HTMLAnchorElement>
    const blocked = busy || UNSAFE_HREF.test((href ?? '').replace(/[\u0000-\u001F]/g, ''))
    return <a {...anchor} href={blocked ? undefined : href} className={className} aria-busy={busy || undefined} aria-disabled={blocked || undefined}>{content}</a>
  }
  const { type = 'button', disabled, ...button } = rest as ButtonHTMLAttributes<HTMLButtonElement>
  return <button {...button} type={type} className={className} disabled={disabled || busy} aria-busy={busy || undefined}>{content}</button>
}

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label' | 'title' | 'children'> & { label: string; icon: ReactNode }

export function IconButton({ label, icon, type = 'button', ...rest }: IconButtonProps) {
  return <button {...rest} type={type} className="ico ds-ico" aria-label={label} title={label}>{icon}</button>
}
