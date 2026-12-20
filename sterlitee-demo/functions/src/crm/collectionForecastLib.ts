// Collection forecast and overdue-by-owner. Pure; paise; IST dates.

export interface ForecastRow {
  id: string
  dueOn: string
  balancePaise: number
  needsCertification?: boolean
  certified?: boolean
  ownerEmail?: string
}
export interface ForecastBucket { key: string; certifiedPaise: number; uncertifiedPaise: number; totalPaise: number }

const dnum = (d: string) => Math.floor(Date.parse(`${d}T00:00:00Z`) / 86_400_000)

/** Monday (ISO week start) of the given date. */
export function weekStart(d: string): string {
  const n = dnum(d)
  const dow = (n + 3) % 7 // 1970-01-01 was Thursday; 0 = Monday
  return new Date((n - dow) * 86_400_000).toISOString().slice(0, 10)
}

function forecast(rows: ForecastRow[], today: string, keyOf: (d: string) => string): ForecastBucket[] {
  const map = new Map<string, ForecastBucket>()
  const undated: ForecastBucket = { key: 'undated', certifiedPaise: 0, uncertifiedPaise: 0, totalPaise: 0 }
  for (const r of rows) {
    if (r.balancePaise <= 0) continue
    if (!r.dueOn) {
      if (r.needsCertification && !r.certified) undated.uncertifiedPaise += r.balancePaise
      else undated.certifiedPaise += r.balancePaise
      undated.totalPaise += r.balancePaise
      continue
    }
    if (r.dueOn < today) continue // overdue is reported by overdueByOwner
    const key = keyOf(r.dueOn)
    const b = map.get(key) ?? { key, certifiedPaise: 0, uncertifiedPaise: 0, totalPaise: 0 }
    if (r.needsCertification && !r.certified) b.uncertifiedPaise += r.balancePaise
    else b.certifiedPaise += r.balancePaise
    b.totalPaise += r.balancePaise
    map.set(key, b)
  }
  const out = [...map.values()].sort((a, b) => (a.key < b.key ? -1 : 1))
  if (undated.totalPaise > 0) out.push(undated) // separate 'undated' total, never a week/month bucket
  return out
}

/** Bucket key = Monday of the week. Rows needing an uncertified milestone are counted separately. */
export const forecastByWeek = (rows: ForecastRow[], today: string) => forecast(rows, today, weekStart)
/** Bucket key = 'YYYY-MM'. */
export const forecastByMonth = (rows: ForecastRow[], today: string) => forecast(rows, today, (d) => d.slice(0, 7))

export interface OwnerOverdue { owner: string; count: number; paise: number }
export function overdueByOwner(rows: ForecastRow[], today: string): OwnerOverdue[] {
  const map = new Map<string, OwnerOverdue>()
  for (const r of rows) {
    if (r.balancePaise <= 0 || !r.dueOn || r.dueOn >= today) continue
    const owner = r.ownerEmail || 'unassigned'
    const o = map.get(owner) ?? { owner, count: 0, paise: 0 }
    o.count += 1
    o.paise += r.balancePaise
    map.set(owner, o)
  }
  return [...map.values()].sort((a, b) => b.paise - a.paise || (a.owner < b.owner ? -1 : 1))
}
