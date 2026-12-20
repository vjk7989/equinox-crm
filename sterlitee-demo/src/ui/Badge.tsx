import type { ReactNode } from 'react'
import './display.css'

export type BadgeTone = 'good' | 'warn' | 'bad' | 'info' | 'mute'
export type CategoryColor = 'blue' | 'purple' | 'orange' | 'turquoise' | 'yellow' | 'green' | 'red' | 'pink' | 'gray'
type BadgeProps = { tone?: BadgeTone; color?: CategoryColor | string; category?: string; dot?: boolean; children: ReactNode }

// Square chip with a dot. A tone is a status; a colour is one of the nine --cat-* colours (`category` is the old name).
export const Badge = ({ tone, color, category, dot = true, children }: BadgeProps) => (
  <span className={'chip ' + (tone ? 'chip-' + tone : 'c-' + (color ?? category ?? 'gray'))}>{dot && <i aria-hidden="true" />}{children}</span>
)
