import { useEffect, useRef, type ReactNode, type Ref } from 'react'
import './feedback.css'

export type BannerTone = 'info' | 'warn' | 'good' | 'bad'
const TONES: readonly string[] = ['info', 'warn', 'good', 'bad']

type BannerAction = { label: string; onClick: () => void }
type BannerProps = { tone: BannerTone; children: ReactNode; action?: BannerAction; second?: BannerAction; refusal?: boolean }

// A message that stays on screen while it is true. Only `bad` interrupts assistive tech.
// `refusal` says why a save was turned down: it is also brought into view and given focus.
export function Banner(props: BannerProps) {
  return props.refusal ? <Refusal {...props} /> : view(props)
}

function view({ tone, children, action, second }: BannerProps, ref?: Ref<HTMLDivElement>) {
  const safeTone = TONES.includes(tone) ? tone : 'info'
  return (
    <div ref={ref} tabIndex={ref ? -1 : undefined} className={`banner banner-${safeTone}`} role={safeTone === 'bad' ? 'alert' : 'status'}>
      <span className="banner-msg">{children}</span>
      {action && <button type="button" className="btn" onClick={action.onClick}>{action.label}</button>}
      {second && <button type="button" className="btn" onClick={second.onClick}>{second.label}</button>}
    </div>
  )
}

const show = (node: HTMLElement) => {
  node.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
  node.focus({ preventScroll: true })
}

function Refusal(props: BannerProps) {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useRef('')
  useEffect(() => {
    const node = ref.current
    if (!node || node.textContent === seen.current) return
    seen.current = node.textContent ?? ''
    show(node)
  })
  // The same refusal can come again with nothing new to draw, so a tap on the dialog's buttons shows it again.
  useEffect(() => {
    const dialog = ref.current?.closest('[role="dialog"]')
    if (!dialog) return
    const again = (event: Event) => {
      if (!(event.target as Element).closest('.mo-f button')) return
      // Not while a question such as "Discard changes?" has taken the focus elsewhere.
      setTimeout(() => { if (ref.current && (document.activeElement === document.body || dialog.contains(document.activeElement))) show(ref.current) })
    }
    dialog.addEventListener('click', again)
    return () => dialog.removeEventListener('click', again)
  }, [])
  return view(props, ref)
}
