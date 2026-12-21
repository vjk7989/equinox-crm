// Bank statement import: CSV parse, column mapping, line hash, match suggestions. Pure; integer paise; dates YYYY-MM-DD.
import { createHash } from 'node:crypto'
import type { BankLine, Direction } from './bankCsvLib'

export { applyFormat, parseBankDate, parseCsv } from './bankCsvLib'
export type { BankLine, Direction, RowError } from './bankCsvLib'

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
