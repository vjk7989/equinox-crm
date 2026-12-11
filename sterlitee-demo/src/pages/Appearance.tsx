import { useState, type CSSProperties } from 'react'
import { Check, Monitor, Moon, RotateCcw, Sun } from 'lucide-react'
import { CUSTOM_PRESET_ID, DEFAULT_APPEARANCE, THEME_PRESETS, contrastRatio, isHexColor, readableOn, type AppearanceDoc, type ColorMode } from '../theme'

type AppearanceSettingsProps = {
  appearance: AppearanceDoc
  onChange: (next: AppearanceDoc) => void
  mode: ColorMode
  onModeChange: (mode: ColorMode) => void
}

const MODES: { id: ColorMode; label: string; icon: typeof Sun; hint: string }[] = [
  { id: 'light', label: 'Light', icon: Sun, hint: 'Bright background' },
  { id: 'dark', label: 'Dark', icon: Moon, hint: 'Easier at night' },
  { id: 'system', label: 'System', icon: Monitor, hint: 'Follow this device' },
]

const previewVars = (primary: string, accent: string) => ({ '--primary': primary, '--accent': accent, '--on-primary': readableOn(primary) } as CSSProperties)

export function ModeSwitch({ mode, onModeChange }: Pick<AppearanceSettingsProps, 'mode' | 'onModeChange'>) {
  return (
    <div className="mode-grid" role="radiogroup" aria-label="Color mode">
      {MODES.map(item => {
        const Icon = item.icon
        return (
          <button key={item.id} type="button" role="radio" aria-checked={mode === item.id} className={'mode-card' + (mode === item.id ? ' on' : '')} onClick={() => onModeChange(item.id)}>
            <span className={'mode-sw ' + item.id} aria-hidden="true" />
            <span className="mode-l"><Icon size={14} />{item.label}</span>
            <small>{item.hint}</small>
          </button>
        )
      })}
    </div>
  )
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [text, setText] = useState(value)
  const [lastValue, setLastValue] = useState(value)
  if (value !== lastValue) {
    setLastValue(value)
    setText(value)
  }
  const valid = isHexColor(text)
  return (
    <label className="in color-field">
      <span>{label}</span>
      <div className="color-row">
        <input type="color" aria-label={`${label} picker`} value={value} onChange={event => onChange(event.target.value.toUpperCase())} />
        <input type="text" aria-label={`${label} hex`} value={text} maxLength={7} spellCheck={false}
          onChange={event => {
            const next = event.target.value.trim()
            setText(next)
            if (isHexColor(next)) onChange(next.toUpperCase())
          }} />
      </div>
      {!valid && <em className="err">Use a 6-digit hex colour like #181545</em>}
    </label>
  )
}

export function AppearanceSettings({ appearance, onChange, mode, onModeChange }: AppearanceSettingsProps) {
  const [draft, setDraft] = useState({ primary: appearance.primary, accent: appearance.accent })
  const [synced, setSynced] = useState(appearance)
  if (synced !== appearance) {
    setSynced(appearance)
    setDraft({ primary: appearance.primary, accent: appearance.accent })
  }
  const dirty = draft.primary !== appearance.primary || draft.accent !== appearance.accent
  const isDefault = appearance.primary === DEFAULT_APPEARANCE.primary && appearance.accent === DEFAULT_APPEARANCE.accent
  const lowContrast = contrastRatio(draft.primary, '#FFFFFF') < 3

  return (
    <>
      <div className="panel">
        <h3>Theme</h3>
        <ModeSwitch mode={mode} onModeChange={onModeChange} />
        <small className="muted">Saved on this device only. Each user can pick their own from the profile menu too.</small>
      </div>

      <div className="panel">
        <div className="ph"><h3>Colour scheme</h3>
          <button className="btn" disabled={isDefault} onClick={() => onChange(DEFAULT_APPEARANCE)}><RotateCcw size={14} />Reset to Sterlitee</button></div>
        <p className="muted sm-gap">Applies to everyone in the workspace, including the sign-in page.</p>
        <div className="scheme-grid" role="radiogroup" aria-label="Colour scheme">
          {THEME_PRESETS.map(preset => {
            const on = appearance.presetId === preset.id
            return (
              <button key={preset.id} type="button" role="radio" aria-checked={on} className={'scheme' + (on ? ' on' : '')} style={previewVars(preset.primary, preset.accent)}
                onClick={() => onChange({ presetId: preset.id, primary: preset.primary, accent: preset.accent })}>
                <span className="scheme-sw" aria-hidden="true"><i className="p" /><i className="a" /></span>
                <span className="scheme-l">{preset.label}{on && <Check size={14} />}</span>
              </button>
            )
          })}
        </div>

        <h4 className="sub-h">Custom colours{appearance.presetId === CUSTOM_PRESET_ID && <span className="chip c-gray">In use</span>}</h4>
        <div className="two">
          <ColorField label="Primary (sidebar, buttons)" value={draft.primary} onChange={primary => setDraft(previous => ({ ...previous, primary }))} />
          <ColorField label="Accent (highlights)" value={draft.accent} onChange={accent => setDraft(previous => ({ ...previous, accent }))} />
        </div>
        {lowContrast && <p className="note">This primary colour is light, so buttons will use dark text to stay readable.</p>}

        <div className="theme-preview" style={previewVars(draft.primary, draft.accent)} aria-label="Preview">
          <div className="tp-side"><span className="tp-nav on">Leads</span><span className="tp-nav">Deals</span></div>
          <div className="tp-main">
            <small>Revenue booked</small><b>₹30.5 Cr</b>
            <div className="tp-bars"><i style={{ height: '40%' }} /><i style={{ height: '65%' }} /><i className="a" style={{ height: '90%' }} /></div>
            <span className="tp-btn">New lead</span>
          </div>
        </div>
        <div className="form-actions">
          <button className="btn" disabled={!dirty} onClick={() => setDraft({ primary: appearance.primary, accent: appearance.accent })}>Discard</button>
          <button className="btn pri" disabled={!dirty} onClick={() => onChange({ presetId: CUSTOM_PRESET_ID, ...draft })}>Apply custom colours</button>
        </div>
      </div>
    </>
  )
}
