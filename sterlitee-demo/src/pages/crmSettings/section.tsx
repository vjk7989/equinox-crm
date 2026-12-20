import { memo, useEffect, useState, type ReactNode } from 'react'
import type { CrmSettings } from '../../crm/crmSettings'
import type { Rates } from '../../crm/pricing'
import '../../styles/crm-settings.css'
import { Banner } from '../../ui/Banner'

export type SectionProps = {
  settings: CrmSettings
  save: (change: (current: CrmSettings) => CrmSettings) => void
  notify: (message: string) => void
  roles: { id: string; label: string }[]
  // Active and invited people, for sections that map a setting to each user.
  people?: { email: string; name: string }[]
  // Every lead status, including ones the admin added; sections that pick a status fall back to free text without it.
  leadStatuses?: { id: string; label: string }[]
  // The price list lives in its own document, so the cost sheet section edits it through these.
  rates?: Rates | null
  saveRates?: (rates: Rates) => boolean
  // Admin or a marketing role; the WhatsApp section is read-only without it.
  canManageMarketing?: boolean
  isAdmin?: boolean
}

// The page around the sections registers here so a section can report unsaved edits and ask before Reset. Without a page, Reset runs at once.
export const sectionHost: { current: { setDirty: (dirty: boolean) => void; undo: () => void; askReset: (run: () => void) => void } | null } = { current: null }

// memo keeps SectionFrame itself hook-free (its tests call it as a plain function).
const DirtyReporter = memo(function DirtyReporter({ dirty }: { dirty: boolean }) {
  useEffect(() => { sectionHost.current?.setDirty(dirty); return () => sectionHost.current?.setDirty(false) }, [dirty])
  return null
})

// A draft that follows the saved value until the admin edits it; Save writes it, Reset puts back the saved (or built-in) value.
export function useDraft<TValue>(saved: TValue) {
  const [draft, setDraft] = useState(saved)
  const [revision, setRevision] = useState(JSON.stringify(saved))
  useEffect(() => {
    const next = JSON.stringify(saved)
    if (next !== revision) {
      setRevision(next)
      setDraft(saved)
    }
  }, [saved, revision])
  return { draft, setDraft, dirty: JSON.stringify(draft) !== revision }
}

export function SectionFrame({ title, hint, dirty, errors, onSave, onReset, children }: { title: string; hint?: string; dirty: boolean; errors: string[]; onSave: () => void; onReset: () => void; children: ReactNode }) {
  const host = sectionHost.current
  return (
    <div className="cset-section">
      <DirtyReporter dirty={dirty} />
      <div className="cset-head"><h2>{title}</h2>{hint && <p className="hr-muted">{hint}</p>}</div>
      <div className="cset-body">{children}</div>
      <div className="cset-actions">
        {errors.slice(0, 3).map(error => <Banner tone="bad" key={error}>{error}</Banner>)}
        <button className="btn cset-reset" onClick={() => (host ? host.askReset(onReset) : onReset())}>Reset to defaults</button>
        {host && <button className="btn" disabled={!dirty} onClick={host.undo}>Undo changes</button>}
        <button className="btn pri" disabled={!dirty || errors.length > 0} onClick={onSave}>Save</button>
      </div>
    </div>
  )
}
