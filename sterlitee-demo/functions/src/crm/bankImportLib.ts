// Bank statement import: CSV parse, column mapping, line hash, match suggestions. Pure; integer paise; dates YYYY-MM-DD.
import { createHash } from 'node:crypto'
import { toPaise } from './moneyLib'
import type { BankFormat } from './financeSettingsLib'

/** RFC 4180: quoted fields, "" escapes, embedded commas/newlines, CRLF or LF, optional BOM. Blank lines are dropped. */
export function parseCsv(text: string): string[][] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = [], field = '', quoted = false, any = false
  const endField = () => { row.push(field); field = ''; any = true }
  const endRow = () => { endField(); if (!(row.length === 1 && row[0] === '')) rows.push(row); row = []; any = false }
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++ } else quoted = false } else field += c
    } else if (c === '"' && field === '') quoted = true
    else if (c === ',') endField()
    else if (c === '\r') { if (s[i + 1] === '\n') i++; endRow() }
    else if (c === '\n') endRow()
    else field += c
  }
  if (quoted) throw new Error('Unterminated quoted field')
  if (any || field !== '') endRow()
  return rows
}

export type Direction = 'debit' | 'credit'
export interface BankLine { rowNo: number; date: string; narration: string; reference: string; direction: Direction; amountPaise: number; balancePaise?: number }
export interface RowError { rowNo: number; message: string }

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

export function parseBankDate(raw: string, fmt: BankFormat['dateFormat']): string | null {
  const t = raw.trim()
  let y: number, m: number, d: number
  let g: RegExpMatchArray | null
  if (fmt === 'YYYY-MM-DD') { g = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/); if (!g) return null; [y, m, d] = [+g[1], +g[2], +g[3]] }
  else if (fmt === 'DD-MMM-YYYY') {
    g = t.match(/^(\d{1,2})[- ]([A-Za-z]{3})[- ](\d{4})$/); if (!g) return null
    m = MONTHS.indexOf(g[2].toUpperCase()) + 1; if (!m) return null
    ;[d, y] = [+g[1], +g[3]]
  } else {
    g = t.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/); if (!g) return null
    if (fmt === 'MM/DD/YYYY') [m, d, y] = [+g[1], +g[2], +g[3]]
    else [d, m, y] = [+g[1], +g[2], +g[3]]
  }
  const dt = new Date(Date.UTC(y, m - 1, d))
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

// Cell -> {paise, suffix}; null = blank or zero.
function amountCell(raw: string): { paise: number; suffix: Direction | null } | null {
  let t = raw.trim()
  if (!t) return null
  let suffix: Direction | null = null
  const m = t.match(/^(.*?)\s*(dr|cr)\.?$/i)
  if (m) { suffix = m[2].toLowerCase() === 'dr' ? 'debit' : 'credit'; t = m[1] }
  const paise = toPaise(t.replace(/^(rs\.?|inr|₹)\s*/i, '')) // throws on junk
  return paise === 0 ? null : { paise, suffix }
}

/**
 * Maps CSV rows to lines using a BankFormat. Rows with both or neither of debit/credit, bad dates or bad amounts
 * become error rows (never silently skipped). If debitCol === creditCol the cell must carry a Dr/Cr suffix.
 * Rows before skipRows (header rows) are ignored; rowNo is the 1-based CSV record number (a quoted field with embedded newlines is one record, not several file lines).
 */
export function applyFormat(rows: string[][], f: BankFormat): { lines: BankLine[]; errors: RowError[] } {
  const lines: BankLine[] = [], errors: RowError[] = []
  rows.forEach((r, idx) => {
    if (idx < f.skipRows) return
    const rowNo = idx + 1
    const fail = (message: string) => errors.push({ rowNo, message })
    const date = parseBankDate(r[f.dateCol] ?? '', f.dateFormat)
    if (!date) return fail(`Bad date "${r[f.dateCol] ?? ''}" (expected ${f.dateFormat})`)
    let dr: ReturnType<typeof amountCell>, cr: ReturnType<typeof amountCell>
    try {
      const single = f.debitCol !== null && f.debitCol === f.creditCol
      dr = f.debitCol === null ? null : amountCell(r[f.debitCol] ?? '')
      cr = f.creditCol === null || single ? null : amountCell(r[f.creditCol] ?? '')
      let direction: Direction, amountPaise: number
      if (single) {
        if (!dr) return fail('No amount')
        if (!dr.suffix) return fail('Amount has no Dr/Cr suffix')
        direction = dr.suffix; amountPaise = dr.paise
      } else {
        if (dr && cr) return fail('Both debit and credit have an amount')
        const hit = dr ?? cr
        if (!hit) return fail('Neither debit nor credit has an amount')
        direction = dr ? 'debit' : 'credit'
        if (hit.suffix && hit.suffix !== direction) return fail(`${hit.suffix === 'debit' ? 'Dr' : 'Cr'} suffix in the ${direction} column`)
        amountPaise = hit.paise
      }
      const line: BankLine = { rowNo, date, narration: (r[f.narrationCol] ?? '').trim(), reference: f.refCol === null ? '' : (r[f.refCol] ?? '').trim(), direction, amountPaise }
      if (f.balanceCol !== null && (r[f.balanceCol] ?? '').trim()) {
        const b = amountCell(r[f.balanceCol])
        if (b) line.balancePaise = b.suffix === 'debit' ? -b.paise : b.paise
        else line.balancePaise = 0
      }
      lines.push(line)
    } catch (e) {
      fail(`Bad amount: ${(e as Error).message}`)
    }
  })
  return { lines, errors }
}

/** Stable across re-imports of the same line. `seq` separates genuinely identical lines in one statement (0-based). */
export function lineHash(accountId: string, l: Pick<BankLine, 'date' | 'direction' | 'amountPaise' | 'narration' | 'reference'>, seq = 0): string {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase()
  return createHash('sha256').update(JSON.stringify([accountId, l.date, l.direction, l.amountPaise, norm(l.narration), norm(l.reference), seq])).digest('hex').slice(0, 32)
}

export interface MatchCandidate { id: string; direction: Direction; amountPaise: number; date: string; reference?: string }
export interface MatchSuggestion { rowNo: number; candidateId: string; score: number; daysApart: number; referenceHit: boolean }

const dayNum = (d: string) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 86_400_000)

/**
 * Exact amount + same direction + date within +-windowDays. A reference found in narration/reference boosts the score.
 * One-to-one: best pairs first (score, then closer date, then row/id); a candidate is never suggested twice.
 */
export function suggestMatches(lines: BankLine[], candidates: MatchCandidate[], windowDays: number): MatchSuggestion[] {
  const pairs: MatchSuggestion[] = []
  for (const l of lines) {
    const hay = `${l.narration} ${l.reference}`.toLowerCase()
    for (const c of candidates) {
      if (c.direction !== l.direction || c.amountPaise !== l.amountPaise) continue
      const gap = Math.abs(dayNum(c.date) - dayNum(l.date))
      if (gap > windowDays) continue
      const ref = !!c.reference && c.reference.trim().length >= 3 && hay.includes(c.reference.trim().toLowerCase())
      pairs.push({ rowNo: l.rowNo, candidateId: c.id, daysApart: gap, referenceHit: ref, score: 100 - gap + (ref ? 50 : 0) })
    }
  }
  pairs.sort((a, b) => b.score - a.score || a.daysApart - b.daysApart || a.rowNo - b.rowNo || (a.candidateId < b.candidateId ? -1 : 1))
  const usedRows = new Set<number>(), usedCands = new Set<string>(), out: MatchSuggestion[] = []
  for (const p of pairs) {
    if (usedRows.has(p.rowNo) || usedCands.has(p.candidateId)) continue
    usedRows.add(p.rowNo); usedCands.add(p.candidateId); out.push(p)
  }
  return out.sort((a, b) => a.rowNo - b.rowNo)
}
