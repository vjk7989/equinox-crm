// GST and TDS maths. Pure; money is integer paise, rates are basis points (1800 = 18%).

export type TaxMode = 'exempt' | 'inclusive' | 'exclusive'
export type TaxRule = { mode: TaxMode; rateBp?: number }
export type GstSplit = { cgst: number; sgst: number; igst: number; total: number }
export type TaxAllocation = { rowId: string; amountPaise: number; track?: 'ats' | 'atb' }
// A row rule overrides the track rule; no rule at all means exempt.
export type TaxRow = { id: string; track?: 'ats' | 'atb'; tax?: TaxRule }
export type TaxSettings = { byTrack?: { ats?: TaxRule; atb?: TaxRule }; interState?: boolean }
export type TaxLine = { rowId: string; mode: TaxMode; rateBp: number; taxablePaise: number; gst: GstSplit }
export type TaxResult = { taxablePaise: number; gst: GstSplit; grossPaise: number; lines: TaxLine[] }

export type TdsSection = {
  rateBp: Record<string, number> // by payee kind; 'default' is the fallback
  singleLimitPaise?: number | null
  annualLimitPaise: number
}

const need = (n: unknown, what: string): number => {
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0) throw new Error(`${what} must be a non-negative integer`)
  return n
}
const mulDiv = (a: number, b: number, d: number): number => Math.floor((a * b + Math.floor(d / 2)) / d)

export function gstOnTaxable(taxablePaise: number, rateBp: number, interState: boolean): GstSplit {
  need(taxablePaise, 'taxablePaise'); need(rateBp, 'rateBp')
  return splitTotal(mulDiv(taxablePaise, rateBp, 10_000), interState)
}

export function splitTotal(total: number, interState: boolean): GstSplit {
  if (interState) return { cgst: 0, sgst: 0, igst: total, total }
  const cgst = Math.floor(total / 2)
  return { cgst, sgst: total - cgst, igst: 0, total }
}

export function splitInclusive(grossPaise: number, rateBp: number): { taxablePaise: number; taxPaise: number } {
  need(grossPaise, 'grossPaise'); need(rateBp, 'rateBp')
  const taxPaise = mulDiv(grossPaise, rateBp, 10_000 + rateBp)
  return { taxablePaise: grossPaise - taxPaise, taxPaise }
}

export function taxForAllocations(allocations: TaxAllocation[], rows: TaxRow[], settings: TaxSettings = {}): TaxResult {
  const byId = new Map(rows.map((r) => [r.id, r]))
  const interState = !!settings.interState
  const lines: TaxLine[] = []
  const gst: GstSplit = { cgst: 0, sgst: 0, igst: 0, total: 0 }
  let taxablePaise = 0
  let grossPaise = 0
  for (const a of allocations) {
    need(a.amountPaise, `allocation ${a.rowId} amountPaise`)
    const row = byId.get(a.rowId)
    const track = a.track ?? row?.track
    const rule: TaxRule = row?.tax ?? (track ? settings.byTrack?.[track] : undefined) ?? { mode: 'exempt' }
    const rateBp = rule.mode === 'exempt' ? 0 : need(rule.rateBp, `row ${a.rowId} rateBp`)
    let taxable = a.amountPaise
    let g: GstSplit
    let gross = a.amountPaise
    if (rule.mode === 'inclusive') {
      const s = splitInclusive(a.amountPaise, rateBp)
      taxable = s.taxablePaise
      g = splitTotal(s.taxPaise, interState)
    } else if (rule.mode === 'exclusive') {
      g = gstOnTaxable(taxable, rateBp, interState)
      gross = taxable + g.total
    } else g = splitTotal(0, interState)
    lines.push({ rowId: a.rowId, mode: rule.mode, rateBp, taxablePaise: taxable, gst: g })
    taxablePaise += taxable
    grossPaise += gross
    gst.cgst += g.cgst; gst.sgst += g.sgst; gst.igst += g.igst; gst.total += g.total
  }
  return { taxablePaise, gst, grossPaise, lines }
}

// TDS is 0 while the year-to-date total stays within the annual limit and, if the section has a per-payment limit,
// this payment is within it. A single limit of 0/null/undefined means "no per-payment limit" (annual limit only).
export function tdsOn(basePaise: number, section: string, payeeKind: string, sections: Record<string, TdsSection>, ytdPaise: number): number {
  need(basePaise, 'basePaise'); need(ytdPaise, 'ytdPaise')
  const s = sections[section]
  if (!s) throw new Error(`unknown TDS section ${section}`)
  const withinSingle = !s.singleLimitPaise || basePaise <= s.singleLimitPaise
  if (withinSingle && ytdPaise + basePaise <= s.annualLimitPaise) return 0
  const rate = s.rateBp[payeeKind] ?? s.rateBp.default
  if (rate === undefined) throw new Error(`no TDS rate for ${payeeKind} under ${section}`)
  return mulDiv(basePaise, need(rate, 'rateBp'), 10_000)
}
