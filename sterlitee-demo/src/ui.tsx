export { chipColor, Chip } from './ui/Chip'
export { TopBar } from './ui/TopBar'
export { EmptyState } from './ui/EmptyState'
export { SkeletonRows, SkeletonCards } from './ui/Skeleton'

export const initials = (n: string) => n.split(' ').map(x => x[0]).slice(0, 2).join('')

const ASSET = (file: string) => import.meta.env.BASE_URL + file

export function Logo({ size = 22 }: { size?: number }) {
  return <img src={ASSET('brand-mark.png')} alt="" width={Math.round(size * 1.36)} height={size} className="logo-mark" />
}

export function Wordmark({ height = 40 }: { height?: number }) {
  return <img src={ASSET('brand-logo-h.png')} alt="Sterlitee" height={height} className="logo-h" />
}

export function RegalParkLogo({ height = 56 }: { height?: number }) {
  return <img src={ASSET('regal-park-logo.png')} alt="Regal Park" height={height} />
}
