import { useRef, useState } from 'react'
import { ACCEPT_EXTENSIONS, MAX_FILES, type FileRef } from '../../functions/src/qLib'
import { uploadFile } from './api'
import { formatBytes } from './helpers'

type Props = { questionId: string; hint?: string; files: FileRef[]; creds: { id: string; editKey: string } | null; disabled: boolean; onChange: (files: FileRef[]) => void }
type Pending = { key: string; name: string; progress: number; error?: string }

export function FileBox({ questionId, hint, files, creds, disabled, onChange }: Props) {
  const input = useRef<HTMLInputElement>(null)
  const latest = useRef(files)
  latest.current = files
  const [pending, setPending] = useState<Pending[]>([])
  const [over, setOver] = useState(false)
  const patch = (key: string, change: Partial<Pending>) => setPending(list => list.map(item => (item.key === key ? { ...item, ...change } : item)))

  async function add(picked: FileList | null) {
    if (!picked || !creds) return
    for (const file of Array.from(picked)) {
      const key = `${file.name}-${file.size}-${Math.random()}`
      if (latest.current.length + pending.filter(item => !item.error).length >= MAX_FILES) { setPending(list => [...list, { key, name: file.name, progress: 0, error: `At most ${MAX_FILES} files per question.` }]); continue }
      setPending(list => [...list, { key, name: file.name, progress: 0 }])
      try {
        const saved = await uploadFile(creds.id, creds.editKey, questionId, file, fraction => patch(key, { progress: fraction }))
        latest.current = [...latest.current, saved]
        onChange(latest.current)
        setPending(list => list.filter(item => item.key !== key))
      } catch (error) {
        patch(key, { error: error instanceof Error ? error.message : 'The upload failed.' })
      }
    }
  }

  return (
    <div className="files">
      <div
        className={'drop' + (over ? ' over' : '')}
        onDragOver={event => { event.preventDefault(); setOver(true) }}
        onDragLeave={() => setOver(false)}
        onDrop={event => { event.preventDefault(); setOver(false); if (!disabled) void add(event.dataTransfer.files) }}
      >
        <button type="button" className="btn ghost" disabled={disabled || !creds} onClick={() => input.current?.click()}>Attach files</button>
        <span className="drop-text"><span className="drop-or">or drop them here. </span>{hint ? hint + '. ' : ''}PDF, Word, Excel, CSV, HTML or images, up to 25 MB each, 10 files.</span>
        <input ref={input} type="file" multiple hidden accept={ACCEPT_EXTENSIONS} onChange={event => { void add(event.target.files); event.target.value = '' }} />
      </div>
      <ul className="file-list" aria-live="polite">
        {files.map(file => (
          <li key={file.path}><span className="file-name">{file.name}</span><small>{formatBytes(file.size)}</small>
            <button type="button" className="mini" aria-label={`Remove ${file.name}`} onClick={() => onChange(files.filter(item => item.path !== file.path))}>×</button>
          </li>
        ))}
        {pending.map(item => (
          <li key={item.key} className={item.error ? 'bad' : ''}>
            {item.error
              ? <span className="file-main"><span className="file-name">{item.name}</span><small role="alert">{item.error}</small></span>
              : <><span className="file-name">{item.name}</span><progress max={1} value={item.progress} aria-label={`Uploading ${item.name}`} /></>}
            {item.error && <button type="button" className="mini" aria-label={`Dismiss ${item.name}`} onClick={() => setPending(list => list.filter(entry => entry.key !== item.key))}>×</button>}
          </li>
        ))}
      </ul>
    </div>
  )
}
