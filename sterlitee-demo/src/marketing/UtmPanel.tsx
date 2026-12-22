import { useState } from 'react'
import { Banner } from '../ui/Banner'
import { Button } from '../ui/Button'
import { Field } from '../ui/Field'
import { Panel } from '../ui/Panel'
import type { SourceGroup } from '../../functions/src/marketing/mktLib'
import { buildUtmUrl, DEFAULT_LANDING_PAGE, UTM_FIELDS, type UtmValues } from './marketingClient'

export function UtmPanel({ sourceGroups, campaignNames }: { sourceGroups: SourceGroup[]; campaignNames: string[] }) {
  const [page, setPage] = useState(DEFAULT_LANDING_PAGE)
  const [values, setValues] = useState<UtmValues>({})
  const [copied, setCopied] = useState<'' | 'yes' | 'no'>('')
  const sources = sourceGroups.flatMap(group => group.sources)
  const source = values.utm_source?.trim() ?? ''
  const unmapped = source !== '' && !sources.some(item => item.toLowerCase() === source.toLowerCase())
  const link = buildUtmUrl(page, values)
  const suggestions: Partial<Record<string, string[]>> = { utm_source: sources, utm_campaign: campaignNames }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link!)
      setCopied('yes')
    } catch {
      setCopied('no')
    }
  }
  return (
    <Panel title="Link builder">
      <Field label="Page address" hint="The website or a landing page"><input type="url" value={page} onChange={event => { setPage(event.target.value); setCopied('') }} /></Field>
      {UTM_FIELDS.map(field => (
        <div key={field.key}>
          <Field label={field.label} hint={field.hint || undefined}><input list={suggestions[field.key] ? `list-${field.key}` : undefined} value={values[field.key] ?? ''} onChange={event => { setValues({ ...values, [field.key]: event.target.value }); setCopied('') }} /></Field>
          {suggestions[field.key] && <datalist id={`list-${field.key}`}>{suggestions[field.key]!.map(item => <option key={item} value={item} />)}</datalist>}
        </div>
      ))}
      {unmapped && <Banner tone="warn">"{source}" is not in any source group, so these leads will show under Unmapped sources.</Banner>}
      {link ? <p className="mkt-link">{link}</p> : <p className="hr-muted">Enter a web address and a source to make the link.</p>}
      <Button variant="primary" disabled={!link} onClick={copy}>Copy link</Button>
      {copied === 'yes' && <Banner tone="good">Link copied.</Banner>}
      {copied === 'no' && <Banner tone="bad">Could not copy. Select the link above and copy it.</Banner>}
    </Panel>
  )
}
