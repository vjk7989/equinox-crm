import { useEffect, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { OTHER_PREFIX, type Answer, type Question } from '../../functions/src/qLib'
import { formatInr, moneyInputText, parseMoney, rowSummary } from './helpers'

export type InputProps = { question: Question; value: Answer | undefined; onChange: (value: Answer | undefined) => void; onEnter: () => void; invalid?: boolean; describedBy: string }

const letter = (index: number) => String.fromCharCode(65 + index)
const asText = (value: Answer | undefined) => (typeof value === 'string' ? value : '')
const isOther = (text: string) => text.startsWith(OTHER_PREFIX)

function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const list = window.matchMedia(query)
    const update = () => setMatches(list.matches)
    list.addEventListener('change', update)
    return () => list.removeEventListener('change', update)
  }, [query])
  return matches
}

function OtherBox({ value, onChange }: { value: string; onChange: (text: string) => void }) {
  return <input className="field other-box" aria-label="Other, please specify" placeholder="Please specify" autoFocus value={value.slice(OTHER_PREFIX.length)} onChange={event => onChange(OTHER_PREFIX + event.target.value)} />
}

function Choices({ question, value, onChange, invalid }: InputProps) {
  const multi = question.type === 'multi'
  const labels = question.type === 'yesno' ? ['Yes', 'No'] : question.options ?? []
  const keys = question.type === 'yesno' ? ['yes', 'no'] : labels
  const selected = multi ? (Array.isArray(value) ? (value as string[]) : []) : typeof value === 'string' ? [value] : []
  const otherValue = selected.find(isOther)
  const toggle = (key: string) => {
    if (!multi) return onChange(selected[0] === key ? undefined : key)
    onChange(selected.includes(key) ? selected.filter(item => item !== key) : [...selected, key])
  }
  const toggleOther = () => {
    if (!multi) return onChange(otherValue ? undefined : OTHER_PREFIX)
    onChange(otherValue ? selected.filter(item => !isOther(item)) : [...selected, OTHER_PREFIX])
  }
  const setOther = (text: string) => onChange(multi ? selected.map(item => (isOther(item) ? text : item)) : text)
  return (
    <div role={multi ? 'group' : 'radiogroup'} aria-labelledby="q-title" aria-invalid={invalid || undefined} className="choices">
      {labels.map((label, index) => {
        const on = selected.includes(keys[index])
        return (
          <button key={label} type="button" role={multi ? 'checkbox' : 'radio'} aria-checked={on} className={'choice' + (on ? ' on' : '')} data-letter={letter(index)} onClick={() => toggle(keys[index])}>
            <kbd>{letter(index)}</kbd><span className={'mark ' + (multi ? 'check' : 'radio')} aria-hidden="true" />
            <span>{label}</span>
            {question.default !== undefined && question.default.toLowerCase() === label.toLowerCase() && <em className="badge">Suggested</em>}
          </button>
        )
      })}
      {question.other && (
        <>
          <button type="button" role={multi ? 'checkbox' : 'radio'} aria-checked={otherValue !== undefined} className={'choice' + (otherValue !== undefined ? ' on' : '')} data-letter={letter(labels.length)} onClick={toggleOther}>
            <kbd>{letter(labels.length)}</kbd><span className={'mark ' + (multi ? 'check' : 'radio')} aria-hidden="true" /><span>Other</span>
          </button>
          {otherValue !== undefined && <OtherBox value={otherValue} onChange={setOther} />}
        </>
      )}
    </div>
  )
}

function TextInput({ question, value, onChange, onEnter, describedBy, invalid }: InputProps) {
  const long = question.type === 'longtext'
  const shared = { className: 'field', autoFocus: true, maxLength: 5000, 'aria-labelledby': 'q-title', 'aria-describedby': describedBy, 'aria-invalid': invalid || undefined, enterKeyHint: 'next' as const, value: asText(value) }
  return long
    ? <textarea {...shared} rows={5} placeholder="Type your answer here" onChange={event => onChange(event.target.value || undefined)} onKeyDown={event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) onEnter() }} />
    : <input {...shared} type="text" placeholder="Type your answer here" onChange={event => onChange(event.target.value || undefined)} onKeyDown={event => { if (event.key === 'Enter') onEnter() }} />
}

function NumberInput({ question, value, onChange, onEnter, describedBy, invalid }: InputProps) {
  const money = question.type === 'money'
  const [text, setText] = useState(typeof value === 'number' ? (money ? formatInr(value) : String(value)) : '')
  const edit = (raw: string) => {
    if (money) {
      const shown = moneyInputText(raw)
      setText(shown)
      return onChange(parseMoney(shown) ?? undefined)
    }
    const cleaned = raw.replace(/[^\d.-]/g, '')
    setText(cleaned)
    const parsed = Number(cleaned)
    onChange(cleaned !== '' && Number.isFinite(parsed) ? parsed : undefined)
  }
  return (
    <div className="money-wrap">
      {money && <span className="rupee" aria-hidden="true">₹</span>}
      <input className={'field' + (money ? ' money' : '')} autoFocus inputMode="decimal" enterKeyHint="next" aria-labelledby="q-title" aria-describedby={describedBy} aria-invalid={invalid || undefined} placeholder={money ? 'Amount' : 'Type a number'} value={text} onChange={event => edit(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') onEnter() }} />
    </div>
  )
}

function DateInput({ value, onChange, onEnter, describedBy, invalid }: InputProps) {
  return <input className="field" type="date" autoFocus enterKeyHint="next" aria-labelledby="q-title" aria-describedby={describedBy} aria-invalid={invalid || undefined} value={asText(value)} onChange={event => onChange(event.target.value || undefined)} onKeyDown={event => { if (event.key === 'Enter') onEnter() }} />
}

function ScaleInput({ question, value, onChange, invalid }: InputProps) {
  const min = question.min ?? 1
  const max = question.max ?? 5
  const steps = Array.from({ length: max - min + 1 }, (_, index) => min + index)
  return (
    <div>
      <div className="scale" role="radiogroup" aria-labelledby="q-title" aria-invalid={invalid || undefined}>
        {steps.map(step => <button key={step} type="button" role="radio" aria-checked={value === step} className={'scale-btn' + (value === step ? ' on' : '')} onClick={() => onChange(value === step ? undefined : step)}>{step}</button>)}
      </div>
      <div className="scale-labels"><span>{question.minLabel}</span><span>{question.maxLabel}</span></div>
    </div>
  )
}

// Rows are edited locally (blank rows stay visible) and only filled rows are stored.
function ListInput({ value, onChange, invalid }: InputProps) {
  const [rows, setRows] = useState<string[]>(Array.isArray(value) && value.length ? (value as string[]) : [''])
  const commit = (next: string[]) => { setRows(next); const filled = next.filter(row => row.trim() !== ''); onChange(filled.length ? filled : undefined) }
  return (
    <div className="rows" aria-invalid={invalid || undefined}>
      {rows.map((row, index) => (
        <div className="row-line" key={index}>
          <input className="field" enterKeyHint="next" aria-label={`Item ${index + 1}`} autoFocus={index === rows.length - 1 && index > 0} maxLength={5000} value={row} placeholder="Type an item" onChange={event => commit(rows.map((item, at) => (at === index ? event.target.value : item)))} onKeyDown={event => { if (event.key === 'Enter' && row.trim()) { event.preventDefault(); event.stopPropagation(); commit([...rows, '']) } }} />
          <button type="button" className="mini" aria-label={`Remove item ${index + 1}`} onClick={() => commit(rows.length > 1 ? rows.filter((_, at) => at !== index) : [''])}>×</button>
        </div>
      ))}
      <button type="button" className="btn ghost" onClick={() => commit([...rows, ''])}>+ Add another</button>
    </div>
  )
}

function TableInput({ question, value, onChange, invalid }: InputProps) {
  const columns = question.columns ?? []
  const blank = () => columns.map(() => '')
  const wide = useMedia('(min-width: 700px)')
  // Phones start with one open row; people add more as needed.
  const initial = Array.isArray(value) && value.length ? (value as string[][]) : Array.from({ length: wide ? Math.max(1, question.rows ?? 3) : 1 }, blank)
  const [rows, setRows] = useState<string[][]>(initial)
  const [open, setOpen] = useState(0)
  const commit = (next: string[][]) => { setRows(next); const filled = next.filter(row => row.some(cell => cell.trim() !== '')); onChange(filled.length ? filled : undefined) }
  const setCell = (rowIndex: number, columnIndex: number, text: string) => commit(rows.map((line, at) => (at === rowIndex ? line.map((cell, index) => (index === columnIndex ? text : cell)) : line)))
  const remove = (rowIndex: number) => { commit(rows.length > 1 ? rows.filter((_, at) => at !== rowIndex) : [blank()]); setOpen(Math.max(0, Math.min(open > rowIndex ? open - 1 : open, rows.length - 2))) }
  const add = () => { commit([...rows, blank()]); setOpen(rows.length) }
  const addButton = <button type="button" className="btn ghost" disabled={rows.length >= 200} onClick={add}>+ Add row</button>
  const removeIcon = (rowIndex: number) => <button type="button" className="mini row-x" aria-label={`Remove row ${rowIndex + 1}`} title="Remove row" onClick={() => remove(rowIndex)}><Trash2 size={18} aria-hidden="true" /></button>

  if (wide && columns.length <= 4) {
    return (
      <div className="rows" aria-invalid={invalid || undefined}>
        <table className="grid-table">
          <thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}<th><span className="sr">Remove</span></th></tr></thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((column, columnIndex) => <td key={column}><input className="field" maxLength={5000} aria-label={`${column}, row ${rowIndex + 1}`} value={row[columnIndex] ?? ''} onChange={event => setCell(rowIndex, columnIndex, event.target.value)} /></td>)}
                <td className="x">{removeIcon(rowIndex)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {addButton}
      </div>
    )
  }
  return (
    <div className="rows" aria-invalid={invalid || undefined}>
      {rows.map((row, rowIndex) => (!wide && rowIndex !== open
        ? <button type="button" key={rowIndex} className="row-sum" onClick={() => setOpen(rowIndex)}>{rowSummary(rowIndex, row)}</button>
        : (
          <fieldset className="table-row" key={rowIndex}>
            <legend className="sr">Row {rowIndex + 1}</legend>
            {!wide && <div className="row-head"><strong>Row {rowIndex + 1}</strong><button type="button" className="btn ghost small" onClick={() => remove(rowIndex)}>Remove row</button></div>}
            <div className="cells">
              {columns.map((column, columnIndex) => (
                <label key={column} className="cell"><span>{column}</span>
                  <input className="field" maxLength={5000} value={row[columnIndex] ?? ''} onChange={event => setCell(rowIndex, columnIndex, event.target.value)} />
                </label>
              ))}
            </div>
            {wide && removeIcon(rowIndex)}
          </fieldset>
        )))}
      {addButton}
    </div>
  )
}

export function AnswerInput(props: InputProps) {
  switch (props.question.type) {
    case 'single': case 'multi': case 'yesno': return <Choices {...props} />
    case 'text': case 'longtext': return <TextInput {...props} />
    case 'number': case 'money': return <NumberInput {...props} />
    case 'date': return <DateInput {...props} />
    case 'scale': return <ScaleInput {...props} />
    case 'list': return <ListInput {...props} />
    case 'table': return <TableInput {...props} />
    default: return null
  }
}

export function answerText(question: Question, value: Answer | undefined): string {
  if (value === undefined) return ''
  if (typeof value === 'number') return question.type === 'money' ? '₹ ' + formatInr(value) : String(value)
  if (typeof value === 'string') return question.type === 'yesno' ? (value === 'yes' ? 'Yes' : 'No') : value.replace(OTHER_PREFIX, 'Other: ')
  if (question.type === 'table') return `${value.length} row${value.length === 1 ? '' : 's'}`
  return (value as string[]).map(item => item.replace(OTHER_PREFIX, 'Other: ')).join(', ')
}
