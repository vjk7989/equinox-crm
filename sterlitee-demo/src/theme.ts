import { useEffect, useState } from 'react'
import { createSpec, isRecord } from './crm/spec'

export type ColorMode = 'light' | 'dark' | 'system'
export type ThemePreset = { id: string; label: string; primary: string; accent: string }
export type AppearanceDoc = { presetId: string; primary: string; accent: string; workspaceName: string; website: string }

export const THEME_PRESETS: ThemePreset[] = [
  { id: 'sterlitee', label: 'Sterlitee Navy & Gold', primary: '#181545', accent: '#C39647' },
  { id: 'emerald', label: 'Emerald & Brass', primary: '#0F4D3A', accent: '#B8913A' },
  { id: 'maroon', label: 'Maroon & Gold', primary: '#5C1A2B', accent: '#C9A04E' },
  { id: 'charcoal', label: 'Charcoal & Copper', primary: '#2A2D34', accent: '#B8733F' },
  { id: 'royal', label: 'Royal Blue & Amber', primary: '#1F3F8F', accent: '#D99A2B' },
  { id: 'teal', label: 'Teal & Coral', primary: '#11505A', accent: '#D9714E' },
]
export const CUSTOM_PRESET_ID = 'custom'
const DEFAULT_PRESET = THEME_PRESETS[0]
export const DEFAULT_WORKSPACE_NAME = 'Sterlitee'
export const DEFAULT_WEBSITE = 'https://sterliteeregalpark.in/'
export const MAX_WORKSPACE_NAME = 40
export const DEFAULT_APPEARANCE: AppearanceDoc = { presetId: DEFAULT_PRESET.id, primary: DEFAULT_PRESET.primary, accent: DEFAULT_PRESET.accent, workspaceName: DEFAULT_WORKSPACE_NAME, website: DEFAULT_WEBSITE }

export function isValidWebsite(value: string) {
  if (value === '') return true
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

const HEX = /^#[0-9a-f]{6}$/i
export const isHexColor = (value: unknown): value is string => typeof value === 'string' && HEX.test(value)

function fromRemote(raw: unknown): AppearanceDoc {
  if (!isRecord(raw)) return DEFAULT_APPEARANCE
  const name = typeof raw.workspaceName === 'string' ? raw.workspaceName.trim().slice(0, MAX_WORKSPACE_NAME) : ''
  const website = typeof raw.website === 'string' && isValidWebsite(raw.website.trim()) ? raw.website.trim() : DEFAULT_WEBSITE
  const workspace = { workspaceName: name || DEFAULT_WORKSPACE_NAME, website }
  if (!isHexColor(raw.primary) || !isHexColor(raw.accent)) return { ...DEFAULT_APPEARANCE, ...workspace }
  const presetId = typeof raw.presetId === 'string' ? raw.presetId : CUSTOM_PRESET_ID
  return { presetId, primary: raw.primary.toUpperCase(), accent: raw.accent.toUpperCase(), ...workspace }
}

export const APPEARANCE_SPEC = createSpec<AppearanceDoc>({
  storageKey: 'sterlitee.appearance',
  empty: DEFAULT_APPEARANCE,
  fromRemote,
  toRemote: doc => ({ version: 1, updatedAt: Date.now(), presetId: doc.presetId, primary: doc.primary, accent: doc.accent, workspaceName: doc.workspaceName, website: doc.website }),
})

const channel = (value: number) => {
  const c = value / 255
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
}
export function luminance(hex: string) {
  const n = parseInt(hex.slice(1), 16)
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}
export const contrastRatio = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
export const readableOn = (hex: string) => (contrastRatio(hex, '#FFFFFF') >= contrastRatio(hex, '#111111') ? '#FFFFFF' : '#111111')

export function applyAppearance(doc: AppearanceDoc) {
  const root = document.documentElement.style
  root.setProperty('--primary', doc.primary)
  root.setProperty('--accent', doc.accent)
  root.setProperty('--on-primary', readableOn(doc.primary))
  root.setProperty('--on-accent', readableOn(doc.accent))
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', doc.primary)
  document.title = `${doc.workspaceName} CRM`
}

const MODE_KEY = 'sterlitee.colorMode'
const DARK_QUERY = '(prefers-color-scheme: dark)'

export function readColorMode(): ColorMode {
  try {
    const value = localStorage.getItem(MODE_KEY)
    return value === 'dark' || value === 'system' ? value : 'light'
  } catch {
    return 'light'
  }
}

const resolveMode = (mode: ColorMode) => (mode === 'system' ? (window.matchMedia?.(DARK_QUERY).matches ? 'dark' : 'light') : mode)
export const applyColorMode = (mode: ColorMode) => { document.documentElement.dataset.mode = resolveMode(mode) }

export function useColorMode() {
  const [mode, setModeState] = useState<ColorMode>(readColorMode)
  useEffect(() => {
    applyColorMode(mode)
    if (mode !== 'system' || !window.matchMedia) return
    const query = window.matchMedia(DARK_QUERY)
    const onChange = () => applyColorMode('system')
    query.addEventListener('change', onChange)
    return () => query.removeEventListener('change', onChange)
  }, [mode])
  const setMode = (next: ColorMode) => {
    try { localStorage.setItem(MODE_KEY, next) } catch { /* private mode: keep for this tab only */ }
    setModeState(next)
  }
  return { mode, setMode }
}

export function applyStoredTheme() {
  applyAppearance(APPEARANCE_SPEC.readLocal())
  applyColorMode(readColorMode())
}
